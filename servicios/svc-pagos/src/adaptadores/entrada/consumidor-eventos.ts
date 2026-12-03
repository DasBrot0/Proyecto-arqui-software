import type { Channel, ConsumeMessage } from 'amqplib';
import type { EventoDominio } from '../../dominio/eventos';
import { log } from '../../observabilidad/log';
import { declararCola } from '../salida/mensajeria/topologia';
import { EventoInvalidoError, type ValidadorEventos } from '../salida/mensajeria/validador-eventos';

export type ManejadorEvento = (evento: EventoDominio) => Promise<void>;

export interface OpcionesConsumidor {
  cola: string;
  manejadores: Record<string, ManejadorEvento>; // por tipo de evento
  validador: ValidadorEventos;
  prefetch?: number;
  maxIntentos?: number;
  esperaBaseMs?: number;
}

// Adaptador de entrada AMQP: valida el evento contra su contrato, llama al caso de uso y confirma.
// La idempotencia la resuelve el caso de uso (tabla de eventos procesados en la misma transacción).
// Un evento inválido va directo a la DLQ; un error se reintenta con espera creciente y, al agotar
// los intentos, también va a la DLQ.
// ESC-PAG-10 (interoperabilidad), ADR-TAC-PAG-10 y DEC-16: el ack se envía solo después del commit,
// así que un fallo reentrega el mensaje y la tabla `evento_procesado` evita el efecto doble.
export async function iniciarConsumidor(canal: Channel, opciones: OpcionesConsumidor) {
  const { cola, manejadores, prefetch = 10, maxIntentos = 5, esperaBaseMs = 1000 } = opciones;
  await declararCola(
    canal,
    cola,
    Object.keys(manejadores).map((tipo) => `${tipo}.v1`),
  );
  await canal.prefetch(prefetch);
  await canal.consume(cola, (mensaje) => {
    if (mensaje) void procesarMensaje(canal, mensaje, opciones, maxIntentos, esperaBaseMs);
  });
  log('info', `Consumiendo la cola ${cola}`, { eventos: Object.keys(manejadores) });
}

export async function procesarMensaje(
  canal: Pick<Channel, 'ack' | 'nack' | 'sendToQueue'>,
  mensaje: ConsumeMessage,
  opciones: Pick<OpcionesConsumidor, 'cola' | 'manejadores' | 'validador'>,
  maxIntentos = 5,
  esperaBaseMs = 1000,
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
    await new Promise((r) => setTimeout(r, esperaBaseMs * 2 ** (intentos - 1)));
    canal.sendToQueue(cola, mensaje.content, {
      ...mensaje.properties,
      persistent: true,
      headers: { ...mensaje.properties.headers, 'x-intentos': intentos },
    });
    canal.ack(mensaje);
  }
}
