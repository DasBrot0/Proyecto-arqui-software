import type { Canal, Destinatario, Envio, Mensaje } from '../../../dominio/notificacion';
import type {
  CanalNotificacion,
  DirectorioDestinatarios,
  RegistroEnvios,
} from '../../../dominio/puertos';

// Adaptadores en memoria para pruebas y desarrollo sin Docker.
export class DirectorioMemoria implements DirectorioDestinatarios {
  constructor(readonly contactos = new Map<string, Destinatario>()) {}

  async obtener(pedidoId: string): Promise<Destinatario | null> {
    return this.contactos.get(pedidoId) ?? null;
  }
}

export class RegistroEnviosMemoria implements RegistroEnvios {
  readonly envios = new Map<string, Envio>();

  async yaEnviado(eventId: string, canal: Canal): Promise<boolean> {
    const e = this.envios.get(`${eventId}:${canal}`);
    return e?.estado === 'ENVIADO' || e?.estado === 'DESCARTADO';
  }

  async registrar(envio: Envio): Promise<void> {
    this.envios.set(`${envio.eventId}:${envio.canal}`, envio);
  }
}

export class CanalMemoria implements CanalNotificacion {
  readonly enviados: Mensaje[] = [];
  fallar?: (m: Mensaje) => Error | undefined;

  async enviar(mensaje: Mensaje): Promise<{ proveedorMensajeId: string }> {
    const error = this.fallar?.(mensaje);
    if (error) throw error;
    this.enviados.push(mensaje);
    return { proveedorMensajeId: `sim-${this.enviados.length}` };
  }
}
