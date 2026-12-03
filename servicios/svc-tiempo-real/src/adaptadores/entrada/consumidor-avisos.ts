import type { Channel } from 'amqplib';
import { EVENTOS_AVISADOS, type AvisosTiempoReal } from '../../dominio/avisos';
import { log } from '../../observabilidad/log';
import { contarAviso } from '../../observabilidad/metricas';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor, type ManejadorEvento } from './consumidor-eventos';

// Cola `tiempo-real.eventos` (+ `tiempo-real.eventos.dlq`) enlazada a `qhatu.eventos` con
// SubpedidoCreado.v1, PagoConfirmado.v1, DisputaAbierta.v1 y DisputaResuelta.v1.
export const COLA_TIEMPO_REAL = 'tiempo-real.eventos';

export function crearManejador(avisos: AvisosTiempoReal): ManejadorEvento {
  return async (evento) => {
    const r = await avisos.difundir(evento);
    contarAviso(evento.tipo, r);
    log('info', 'Aviso en vivo', { tipo: evento.tipo, eventId: evento.eventId, ...r });
  };
}

export function iniciarConsumidorAvisos(
  canal: Channel,
  avisos: AvisosTiempoReal,
  validador: ValidadorEventos,
): Promise<void> {
  const manejar = crearManejador(avisos);
  return iniciarConsumidor(canal, {
    cola: COLA_TIEMPO_REAL,
    validador,
    prefetch: 50,
    // Pocos reintentos: un aviso tardío ya no sirve (la pantalla recarga por REST)
    maxIntentos: 2,
    esperaBaseMs: 500,
    manejadores: Object.fromEntries(EVENTOS_AVISADOS.map((tipo) => [tipo, manejar])),
  });
}
