import type { EventoDominio } from './eventos';
import type { CanalNotificacion, RegistroEnvios } from './puertos';
import { EnvioRechazadoError } from './notificacion';

export interface DatosCampana {
  canal: string;
  destinatario: string;
  plantilla: string;
  variables: Record<string, string>;
}
export class EnviadorCampana {
  constructor(
    private readonly canal: CanalNotificacion,
    private readonly registro: RegistroEnvios,
  ) {}
  async procesar(evento: EventoDominio) {
    const datos = evento.datos as unknown as DatosCampana;
    if (await this.registro.yaEnviado(evento.eventId, datos.canal)) return;
    const base = {
      eventId: evento.eventId,
      correlationId: evento.correlationId,
      tipo: evento.tipo,
      canal: datos.canal,
      destinatario: datos.destinatario,
    };
    try {
      const resultado = await this.canal.enviar({
        canal: datos.canal,
        destinatario: datos.destinatario,
        plantilla: datos.plantilla,
        datos: datos.variables,
        idempotencyKey: evento.eventId + ':' + datos.canal,
      });
      await this.registro.registrar({ ...base, estado: 'ENVIADO', ...resultado });
    } catch (error) {
      const definitivo = error instanceof EnvioRechazadoError;
      await this.registro.registrar({
        ...base,
        estado: definitivo ? 'DESCARTADO' : 'FALLIDO',
        error: 'Error de entrega',
      });
      if (!definitivo) throw error;
    }
  }
}
