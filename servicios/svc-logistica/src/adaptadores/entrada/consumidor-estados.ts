import type { Channel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import { ColaLlenaError } from '../../api/webhooks';
import type { ServicioEnvios } from '../../dominio/envios';
import {
  NoEncontradoError,
  ReglaNegocioError,
  SolicitudInvalidaError,
} from '../../dominio/errores';
import type { ColaEstadosCourier, MensajeEstadoCourier } from '../../dominio/puertos';
import { log } from '../../observabilidad/log';
import { declararCola } from '../salida/mensajeria/topologia';

// ESC-LOG-08 (0 confirmaciones perdidas), DEC-26 y DEC-30 de la iteración 3 (9.4).
// Cola durable de estados de couriers (ADR-LOG-02, ADR-TAC-LOG-04): acotada a 100 000 mensajes;
// llena, rechaza la publicación y el receptor responde 503 para que el courier reintente.
export const COLA_ESTADOS = 'logistica.estados-courier';
export const ARGUMENTOS_COLA_ESTADOS = {
  'x-max-length': 100_000,
  'x-overflow': 'reject-publish',
};

// Errores que no se arreglan reintentando: van directo a la DLQ (revisión)
function esDefinitivo(err: unknown) {
  return (
    err instanceof NoEncontradoError ||
    err instanceof ReglaNegocioError ||
    err instanceof SolicitudInvalidaError
  );
}

// Lógica del Consumidor de estados, común al adaptador AMQP y a la cola en memoria de las pruebas
export function procesarEstado(envios: ServicioEnvios, mensaje: MensajeEstadoCourier) {
  return envios.registrarEstadoWebhook(mensaje.courierId, mensaje.cuerpo, mensaje.idNotificacion);
}

// Publicador del Receptor de webhooks: espera la confirmación del broker antes del 202
export class ColaEstadosAmqp implements ColaEstadosCourier {
  constructor(private readonly canal: ConfirmChannel) {}

  async iniciar() {
    await declararCola(this.canal, COLA_ESTADOS, [], ARGUMENTOS_COLA_ESTADOS);
  }

  encolar(mensaje: MensajeEstadoCourier): Promise<void> {
    return new Promise((ok, mal) => {
      this.canal.sendToQueue(
        COLA_ESTADOS,
        Buffer.from(JSON.stringify(mensaje)),
        { persistent: true, contentType: 'application/json', messageId: mensaje.idNotificacion },
        (err) => (err ? mal(new ColaLlenaError('Cola de estados llena; reintente')) : ok()),
      );
    });
  }
}

export async function consumirEstados(
  canal: Channel,
  envios: ServicioEnvios,
  prefetch = 20,
  maxIntentos = 5,
) {
  await declararCola(canal, COLA_ESTADOS, [], ARGUMENTOS_COLA_ESTADOS);
  await canal.prefetch(prefetch);
  await canal.consume(COLA_ESTADOS, (m) => {
    if (m) void manejar(canal, m, envios, maxIntentos);
  });
  log('info', `Consumiendo la cola ${COLA_ESTADOS}`, { prefetch });
}

async function manejar(
  canal: Channel,
  m: ConsumeMessage,
  envios: ServicioEnvios,
  maxIntentos: number,
) {
  let mensaje: MensajeEstadoCourier;
  try {
    mensaje = JSON.parse(m.content.toString());
  } catch {
    canal.nack(m, false, false);
    return;
  }
  try {
    const resultado = await procesarEstado(envios, mensaje);
    log('info', 'Estado de courier procesado', {
      courier: mensaje.courierId,
      idNotificacion: mensaje.idNotificacion,
      resultado,
      demoraMs: Date.now() - Date.parse(mensaje.recibidoEn),
    });
    canal.ack(m);
  } catch (err) {
    const intentos = Number(m.properties.headers?.['x-intentos'] ?? 0) + 1;
    if (esDefinitivo(err) || intentos >= maxIntentos) {
      log('error', 'Estado de courier enviado a la DLQ', {
        courier: mensaje.courierId,
        idNotificacion: mensaje.idNotificacion,
        intentos,
        error: String(err),
      });
      canal.nack(m, false, false);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** (intentos - 1)));
    canal.sendToQueue(COLA_ESTADOS, m.content, {
      ...m.properties,
      persistent: true,
      headers: { ...m.properties.headers, 'x-intentos': intentos },
    });
    canal.ack(m);
  }
}
