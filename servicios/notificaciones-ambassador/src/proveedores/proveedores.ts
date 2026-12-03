import { randomUUID } from 'node:crypto';
import { ErrorProveedor, type Mensaje, type ProveedorMensajeria } from '../dominio/mensaje';

type Fetch = typeof fetch;

function errorPorStatus(nombre: string, status: number): ErrorProveedor {
  // 429 y 5xx son transitorios; el resto de 4xx es un rechazo definitivo
  const reintentable = status === 408 || status === 429 || status >= 500;
  return new ErrorProveedor(`${nombre} respondió ${status}`, reintentable, status);
}

// WhatsApp Business Cloud API: mensaje de plantilla aprobada. El token lo lee el ambassador
// (Secrets Manager → variable de entorno de la tarea); el worker nunca lo ve.
export class WhatsAppCloudApi implements ProveedorMensajeria {
  readonly nombre = 'whatsapp-cloud-api';

  constructor(
    private readonly apiUrl: string, // p. ej. https://graph.facebook.com/v20.0/<phone-number-id>
    private readonly token: string,
    private readonly idioma = 'es',
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async enviar(m: Mensaje, signal?: AbortSignal): Promise<{ proveedorMensajeId: string }> {
    const res = await this.fetchFn(`${this.apiUrl}/messages`, {
      method: 'POST',
      signal,
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: m.destinatario,
        type: 'template',
        template: {
          name: m.plantilla,
          language: { code: this.idioma },
          components: [
            {
              type: 'body',
              parameters: Object.values(m.datos).map((text) => ({ type: 'text', text })),
            },
          ],
        },
      }),
    });
    if (!res.ok) throw errorPorStatus(this.nombre, res.status);
    const cuerpo = (await res.json()) as { messages?: { id: string }[] };
    return { proveedorMensajeId: cuerpo.messages?.[0]?.id ?? randomUUID() };
  }
}

// Correo por HTTP hacia un relé de envío (en AWS, Amazon SES detrás de un endpoint interno).
// Decisión de implementación: el ambassador no incluye el SDK de AWS; el adaptador de SES con
// firma SigV4 se agrega detrás de este mismo puerto.
export class CorreoHttp implements ProveedorMensajeria {
  readonly nombre = 'correo-ses';

  constructor(
    private readonly apiUrl: string,
    private readonly token: string,
    private readonly remitente: string,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async enviar(m: Mensaje, signal?: AbortSignal): Promise<{ proveedorMensajeId: string }> {
    const res = await this.fetchFn(this.apiUrl, {
      method: 'POST',
      signal,
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        remitente: this.remitente,
        destinatario: m.destinatario,
        plantilla: m.plantilla,
        datos: m.datos,
      }),
    });
    if (!res.ok) throw errorPorStatus(this.nombre, res.status);
    const cuerpo = (await res.json()) as { messageId?: string };
    return { proveedorMensajeId: cuerpo.messageId ?? randomUUID() };
  }
}

// Proveedor simulado para desarrollo y demos: latencia y porcentaje de fallas configurables.
export class ProveedorSimulado implements ProveedorMensajeria {
  readonly enviados: Mensaje[] = [];

  constructor(
    readonly nombre: string,
    public porcentajeFallas = 0,
    private readonly latenciaMs = 0,
    private readonly aleatorio: () => number = Math.random,
  ) {}

  async enviar(m: Mensaje, signal?: AbortSignal): Promise<{ proveedorMensajeId: string }> {
    if (this.latenciaMs > 0) await new Promise((r) => setTimeout(r, this.latenciaMs));
    if (this.aleatorio() * 100 < this.porcentajeFallas) {
      throw new ErrorProveedor(`${this.nombre}: falla simulada`, true, 503);
    }
    signal?.throwIfAborted();
    this.enviados.push(m);
    return { proveedorMensajeId: `${this.nombre}-${randomUUID()}` };
  }
}
