import type { EventoDominio } from './eventos';
import { armarMensajes, EnvioRechazadoError, pedidoDelEvento } from './notificacion';
import type {
  CanalNotificacion,
  DirectorioDestinatarios,
  RegistroEnvios,
  PreferenciasNotificacion,
} from './puertos';

export interface ResultadoNotificacion {
  enviados: number;
  omitidos: number;
  rechazados: number;
}

// Caso de uso: convierte un evento de dominio en mensajes y los envía por cada canal.
// Idempotente por (eventId, canal): si el evento llega repetido o se reintenta, solo se envían
// los canales que faltan. Si un canal falla de forma transitoria se lanza el error para que el
export class Notificador {
  constructor(
    private readonly directorio: DirectorioDestinatarios,
    private readonly canal: CanalNotificacion,
    private readonly envios: RegistroEnvios,
    private readonly preferencias?: PreferenciasNotificacion,
  ) {}

  async procesar(evento: EventoDominio): Promise<ResultadoNotificacion> {
    const resultado: ResultadoNotificacion = { enviados: 0, omitidos: 0, rechazados: 0 };
    const pedidoId = pedidoDelEvento(evento);
    if (!pedidoId) return resultado;
    const destinatario = await this.directorio.obtener(pedidoId);
    if (!destinatario) return resultado;

    let errorTransitorio: unknown;
    const canales = await this.preferencias?.activas(destinatario.compradorId);
    for (const mensaje of armarMensajes(evento, destinatario, canales)) {
      if (await this.envios.yaEnviado(evento.eventId, mensaje.canal)) {
        resultado.omitidos++;
        continue;
      }
      const base = {
        eventId: evento.eventId,
        pedidoId,
        correlationId: evento.correlationId,
        tipo: evento.tipo,
        canal: mensaje.canal,
        destinatario: mensaje.destinatario,
      };
      try {
        const { proveedorMensajeId } = await this.canal.enviar(mensaje);
        await this.envios.registrar({ ...base, estado: 'ENVIADO', proveedorMensajeId });
        resultado.enviados++;
      } catch (err) {
        if (err instanceof EnvioRechazadoError) {
          // Definitivo: se registra y no se reintenta
          await this.envios.registrar({ ...base, estado: 'DESCARTADO', error: err.message });
          resultado.rechazados++;
          continue;
        }
        await this.envios.registrar({ ...base, estado: 'FALLIDO', error: String(err) });
        errorTransitorio ??= err;
      }
    }
    if (errorTransitorio) throw errorTransitorio;
    return resultado;
  }
}
