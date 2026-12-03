import type { ConfirmChannel } from 'amqplib';
import { EVENTOS_NOTIFICADOS } from '../../dominio/notificacion';
import type { Notificador } from '../../dominio/notificador';
import { contarNotificacion } from '../../observabilidad/metricas';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor, type ManejadorEvento } from './consumidor-eventos';

// Cola `notificaciones.transaccional` (ADR-TAC-PED-04) enlazada a los eventos que se notifican.
// Los fallos transitorios se reintentan con espera creciente y luego van a la DLQ.
export const COLA_TRANSACCIONAL = 'notificaciones.transaccional';

export async function iniciarConsumidores(
  canal: ConfirmChannel,
  notificador: Notificador,
  validador: ValidadorEventos,
): Promise<void> {
  const manejar: ManejadorEvento = async (evento) => {
    try {
      const r = await notificador.procesar(evento);
      contarNotificacion(evento.tipo, 'ok', r.enviados);
    } catch (err) {
      contarNotificacion(evento.tipo, 'error', 1);
      throw err;
    }
  };
  await iniciarConsumidor(canal, {
    cola: COLA_TRANSACCIONAL,
    validador,
    prefetch: 20,
    manejadores: Object.fromEntries(EVENTOS_NOTIFICADOS.map((tipo) => [tipo, manejar])),
  });
}
