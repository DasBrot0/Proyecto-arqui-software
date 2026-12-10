import type { CanalActivo, Canal, Destinatario, Envio, Mensaje } from './notificacion';

// Puertos del dominio de notificaciones.

// Contacto del comprador de un pedido (svc-pedidos guarda el contacto en el checkout).
export interface DirectorioDestinatarios {
  obtener(pedidoId: string): Promise<Destinatario | null>;
}

// habla con WhatsApp Business Cloud API y Amazon SES.
export interface CanalNotificacion {
  enviar(mensaje: Mensaje): Promise<{ proveedorMensajeId: string }>;
}

// Registro de envíos en el esquema `notificaciones`: un envío por (eventId, canal).
export interface RegistroEnvios {
  yaEnviado(eventId: string, canal: Canal): Promise<boolean>;
  registrar(envio: Envio): Promise<void>;
}

export interface PreferenciasNotificacion {
  activas(usuarioId?: string): Promise<CanalActivo[]>;
}
