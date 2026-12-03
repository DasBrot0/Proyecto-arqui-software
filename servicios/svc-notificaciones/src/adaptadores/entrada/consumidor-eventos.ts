import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import type { EventoDominio } from '../../dominio/eventos';
import { log } from '../../observabilidad/log';
import { contarDlq } from '../../observabilidad/metricas';
import { declararCola } from '../salida/mensajeria/topologia';
import { EventoInvalidoError, type ValidadorEventos } from '../salida/mensajeria/validador-eventos';

export type ManejadorEvento = (evento: EventoDominio) => Promise<void>;

export interface OpcionesConsumidor {
  cola: string;
  manejadores: Record<string, ManejadorEvento>; // por tipo de evento
  validador: ValidadorEventos;
  prefetch?: number;
  maxIntentos?: number;
}

// ESC-PED-02 (Disponibilidad) · ADR-TAC-PED-02 (táctica Reintentos) · DEC-36 (9.5, iteración 4).
// Cola durable con espera creciente: cubre caídas del proveedor de minutos u horas.
// Adaptador de entrada AMQP: valida el evento contra su contrato, llama al caso de uso y confirma.
// La idempotencia la resuelve el caso de uso (tabla de eventos procesados en la misma transacción).
// Un evento inválido va directo a la DLQ; un error se reintenta con espera creciente y, al agotar
// los intentos, también va a la DLQ.
const REINTENTOS = [
  { cola: 'notificaciones.reintento-30s', ttl: 30000 },
  { cola: 'notificaciones.reintento-1m', ttl: 60000 },
  { cola: 'notificaciones.reintento-2m', ttl: 120000 },
  { cola: 'notificaciones.reintento-4m', ttl: 240000 },
  { cola: 'notificaciones.reintento-5m', ttl: 300000 },
];

// ADR-TAC-PED-02: 30 s, 1, 2 y 4 min y luego cada 5 min hasta 48 intentos (unas 3.7 h); después, DLQ.
export const MAX_INTENTOS = Number(process.env.NOTIFICACIONES_MAX_INTENTOS ?? 48);

// Cola de espera del intento n (1, 2, ...): la última (5 min) se repite hasta agotar los intentos
export function colaDeEspera(intentos: number) {
  return REINTENTOS[Math.min(intentos, REINTENTOS.length) - 1];
}

export async function iniciarConsumidor(canal: ConfirmChannel, opciones: OpcionesConsumidor) {
  const { cola, manejadores, prefetch = 10, maxIntentos = MAX_INTENTOS } = opciones;
  await declararCola(
    canal,
    cola,
    Object.keys(manejadores).map((tipo) => `${tipo}.v1`),
  );
  for (const { cola: espera, ttl } of REINTENTOS) {
    await canal.assertQueue(espera, {
      durable: true,
      messageTtl: ttl,
      deadLetterExchange: '',
      deadLetterRoutingKey: cola,
    });
  }
  await canal.prefetch(prefetch);
  await canal.consume(cola, (mensaje) => {
    if (mensaje) void procesarMensaje(canal, mensaje, opciones, maxIntentos);
  });
  log('info', `Consumiendo la cola ${cola}`, { eventos: Object.keys(manejadores) });
}

export async function procesarMensaje(
  canal: Pick<ConfirmChannel, 'ack' | 'nack' | 'sendToQueue'>,
  mensaje: ConsumeMessage,
  opciones: Pick<OpcionesConsumidor, 'cola' | 'manejadores' | 'validador'>,
  maxIntentos = MAX_INTENTOS,
): Promise<void> {
  const { cola, manejadores, validador } = opciones;
  let evento: EventoDominio;
  try {
    evento = validador.validar(JSON.parse(mensaje.content.toString()));
  } catch (err) {
    log('error', 'Evento inválido enviado a la DLQ', { cola, error: String(err) });
    canal.nack(mensaje, false, false);
    return;
  }
  const manejador = manejadores[evento.tipo];
  if (!manejador) {
    canal.ack(mensaje);
    return;
  }
  try {
    await manejador(evento);
    canal.ack(mensaje);
  } catch (err) {
    const intentos = Number(mensaje.properties.headers?.['x-intentos'] ?? 0) + 1;
    if (err instanceof EventoInvalidoError || intentos >= maxIntentos) {
      contarDlq(cola);
      log('error', 'Evento enviado a la DLQ tras agotar los intentos', {
        cola,
        eventId: evento.eventId,
        intentos,
        error: String(err),
      });
      canal.nack(mensaje, false, false);
      return;
    }
    log('warn', 'Error al procesar el evento; se reintentará', {
      cola,
      eventId: evento.eventId,
      intentos,
      error: String(err),
    });
    const espera = colaDeEspera(intentos);
    if (!espera) {
      canal.nack(mensaje, false, false);
      return;
    }
    try {
      await new Promise<void>((resolve, reject) =>
        canal.sendToQueue(
          espera.cola,
          mensaje.content,
          {
            ...mensaje.properties,
            persistent: true,
            headers: { ...mensaje.properties.headers, 'x-intentos': intentos },
          },
          (error: unknown) => (error ? reject(error) : resolve()),
        ),
      );
    } catch {
      canal.nack(mensaje, false, true);
      return;
    }
    canal.ack(mensaje);
  }
}
