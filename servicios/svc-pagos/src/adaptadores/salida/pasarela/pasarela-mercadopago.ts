import type {
  ConsultaCobro,
  EstadoConsultado,
  EstadoPasarela,
  NotificacionWebhook,
  PasarelaPagos,
  ResultadoReporte,
  ResultadoWebhook,
} from '../../../dominio/puertos';
import { verificarXSignature } from './x-signature';

// Adaptador de Mercado Pago detrás del puerto PasarelaPagos (ADR-PAG-01). Esqueleto opcional: se
// activa con PASARELA_ADAPTADOR=mercadopago y MERCADOPAGO_ACCESS_TOKEN (leído de Secrets Manager en
// AWS, nunca escrito en el código). Traduce el vocabulario del proveedor al del dominio.
type Fetch = typeof fetch;

interface PagoMp {
  id: number;
  status: string;
  transaction_amount: number;
  external_reference: string;
  status_detail?: string;
}

export function traducirEstado(status: string): EstadoPasarela {
  if (status === 'approved') return 'aprobado';
  if (['rejected', 'cancelled', 'refunded', 'charged_back'].includes(status)) return 'rechazado';
  return 'pendiente';
}

export class PasarelaMercadoPago implements PasarelaPagos {
  readonly nombre = 'mercadopago';

  constructor(
    private readonly accessToken: string,
    private readonly urlBase = 'https://api.mercadopago.com',
    private readonly fetchFn: Fetch = fetch,
    private readonly secretoWebhook = '',
  ) {}

  private async llamar<T>(ruta: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetchFn(this.urlBase + ruta, {
      ...init,
      headers: {
        authorization: `Bearer ${this.accessToken}`,
        'content-type': 'application/json',
        ...(init.headers as Record<string, string>),
      },
    });
    if (!res.ok) throw new Error(`Mercado Pago respondió ${res.status} en ${ruta}`);
    return (await res.json()) as T;
  }

  async crearCobro(s: {
    cobroId: string;
    pedidoId: string;
    montoCentimos: number;
    idempotencyKey: string;
  }) {
    // Checkout Pro: el comprador paga en la página de Mercado Pago (la tarjeta no pasa por Qhatu)
    const preferencia = await this.llamar<{ init_point: string }>('/checkout/preferences', {
      method: 'POST',
      headers: { 'x-idempotency-key': s.idempotencyKey },
      body: JSON.stringify({
        external_reference: s.pedidoId,
        items: [
          {
            title: `Pedido ${s.pedidoId}`,
            quantity: 1,
            unit_price: s.montoCentimos / 100,
            currency_id: 'PEN',
          },
        ],
      }),
    });
    return { referencia: s.pedidoId, urlPago: preferencia.init_point };
  }

  private async buscarPago(referencia: string): Promise<PagoMp | undefined> {
    const r = await this.llamar<{ results: PagoMp[] }>(
      `/v1/payments/search?external_reference=${encodeURIComponent(referencia)}`,
    );
    return r.results[0];
  }

  // Solo lectura: busca el pago por external_reference (= pedidoId), haya o no referencia.
  async consultarEstado(c: ConsultaCobro): Promise<EstadoConsultado> {
    const referencia = c.referencia ?? c.pedidoId;
    const pago = await this.buscarPago(referencia);
    if (!pago) return { estado: 'inexistente' };
    return {
      estado: traducirEstado(pago.status),
      referencia,
      montoCentimos: Math.round(pago.transaction_amount * 100),
      motivo: pago.status_detail,
    };
  }

  async reembolsar(s: { idempotencyKey: string; referencia: string; montoCentimos: number }) {
    const pago = await this.buscarPago(s.referencia);
    if (!pago) throw new Error(`No hay pago en Mercado Pago para ${s.referencia}`);
    const r = await this.llamar<{ id: number }>(`/v1/payments/${pago.id}/refunds`, {
      method: 'POST',
      headers: { 'x-idempotency-key': s.idempotencyKey },
      body: JSON.stringify({ amount: s.montoCentimos / 100 }),
    });
    return { reembolsoId: String(r.id) };
  }

  // Webhook de Mercado Pago: cuerpo `{ data: { id } }` y firma `x-signature` sobre el id del pago;
  // luego se lee el pago para obtener la referencia del dominio (external_reference).
  async verificarWebhook(n: NotificacionWebhook): Promise<ResultadoWebhook> {
    let id: unknown;
    try {
      id = (JSON.parse(n.cuerpo.toString('utf8')) as { data?: { id?: unknown } })?.data?.id;
    } catch {
      return { valida: false, motivo: 'formato' };
    }
    if (id === undefined || id === null || id === '') return { valida: false, motivo: 'formato' };
    const r = verificarXSignature({
      id: String(id),
      cabeceraFirma: n.cabeceras['x-signature'],
      requestId: n.cabeceras['x-request-id'],
      secreto: this.secretoWebhook,
      ahora: n.ahora,
    });
    if (!r.valida) return r;
    const pago = await this.llamar<PagoMp>(`/v1/payments/${encodeURIComponent(String(id))}`);
    return { valida: true, referencia: pago.external_reference };
  }

  async obtenerReporte(desde: Date, hasta: Date): Promise<ResultadoReporte[]> {
    const r = await this.llamar<{ results: PagoMp[] }>(
      `/v1/payments/search?range=date_created&begin_date=${encodeURIComponent(
        desde.toISOString(),
      )}&end_date=${encodeURIComponent(hasta.toISOString())}`,
    );
    return r.results.map((p) => ({
      referencia: p.external_reference,
      montoCentimos: Math.round(p.transaction_amount * 100),
      estado: traducirEstado(p.status),
    }));
  }
}
