// Contrato local entre svc-notificaciones y su ambassador (sidecar, http://localhost:9100).
export type Canal = 'whatsapp' | 'correo';
export const CANALES: Canal[] = ['whatsapp', 'correo'];

export interface Mensaje {
  canal: Canal;
  destinatario: string;
  plantilla: string;
  datos: Record<string, string>;
  idempotencyKey: string;
}

export interface ResultadoEnvio {
  estado: 'enviado';
  proveedorMensajeId: string;
}

// Puerto hacia cada proveedor externo (WhatsApp Business Cloud API, Amazon SES, simulados).
export interface ProveedorMensajeria {
  readonly nombre: string;
  enviar(mensaje: Mensaje, signal?: AbortSignal): Promise<{ proveedorMensajeId: string }>;
}

export class MensajeInvalidoError extends Error {}

// Error del proveedor: los reintentables (timeout, 429, 5xx) cuentan para el interruptor;
// los definitivos (4xx, p. ej. número inválido) se devuelven al worker sin reintentar.
export class ErrorProveedor extends Error {
  constructor(
    mensaje: string,
    readonly reintentable: boolean,
    readonly status?: number,
  ) {
    super(mensaje);
  }
}

export function validarMensaje(cuerpo: unknown): Mensaje {
  const m = cuerpo as Partial<Mensaje> | undefined;
  if (!m || !CANALES.includes(m.canal as Canal)) {
    throw new MensajeInvalidoError('canal debe ser whatsapp o correo');
  }
  for (const campo of ['destinatario', 'plantilla', 'idempotencyKey'] as const) {
    if (typeof m[campo] !== 'string' || m[campo].trim().length === 0 || m[campo].length > 200) {
      throw new MensajeInvalidoError(`${campo} es obligatorio`);
    }
  }
  if (
    m.datos !== undefined &&
    (typeof m.datos !== 'object' ||
      m.datos === null ||
      Array.isArray(m.datos) ||
      Object.values(m.datos).some((v) => typeof v !== 'string'))
  ) {
    throw new MensajeInvalidoError('datos debe ser un objeto');
  }
  return { ...(m as Mensaje), datos: m.datos ?? {} };
}
