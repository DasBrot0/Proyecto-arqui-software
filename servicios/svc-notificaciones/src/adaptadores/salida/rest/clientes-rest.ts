import {
  EnvioRechazadoError,
  type Destinatario,
  type Mensaje,
} from '../../../dominio/notificacion';
import type { CanalNotificacion, DirectorioDestinatarios } from '../../../dominio/puertos';

type Fetch = typeof fetch;

// ESC-PED-02 · patrón Ambassador (8.1, DEC-36): el worker solo conoce localhost:9100.
// Adaptador de CanalNotificacion: llama al ambassador (sidecar en la misma tarea, localhost:9100).
// El worker no conoce a WhatsApp ni a SES ni sus credenciales; los reintentos con backoff, el
// interruptor de circuito y el límite de tasa por proveedor los aplica el ambassador.
export class ClienteAmbassador implements CanalNotificacion {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 15000,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async enviar(mensaje: Mensaje): Promise<{ proveedorMensajeId: string }> {
    const res = await this.fetchFn(`${this.baseUrl}/v1/mensajes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(mensaje),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.ok) {
      const cuerpo = (await res.json()) as { proveedorMensajeId: string };
      return { proveedorMensajeId: cuerpo.proveedorMensajeId };
    }
    await res.body?.cancel();
    // 429 (tasa), 503 (circuito abierto) y 5xx son transitorios: se reintenta desde la cola
    if (res.status === 429 || res.status >= 500) {
      throw new Error(`Ambassador respondió ${res.status}`);
    }
    throw new EnvioRechazadoError(`Ambassador rechazó el mensaje (${res.status})`);
  }
}

// Directorio de destinatarios: API interna de svc-pedidos (mismo módulo).
export class DirectorioPedidos implements DirectorioDestinatarios {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 2000,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async obtener(pedidoId: string): Promise<Destinatario | null> {
    const res = await this.fetchFn(
      `${this.baseUrl}/v1/interno/pedidos/${encodeURIComponent(pedidoId)}/contacto`,
      { signal: AbortSignal.timeout(this.timeoutMs) },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`svc-pedidos respondió ${res.status}`);
    const c = (await res.json()) as Destinatario;
    return { correo: c.correo ?? undefined, telefono: c.telefono ?? undefined };
  }
}
