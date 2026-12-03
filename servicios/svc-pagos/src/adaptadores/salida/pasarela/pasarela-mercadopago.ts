import type { EstadoPasarela, PasarelaPagos, ResultadoReporte } from '../../../dominio/puertos';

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

  async consultarEstado(referencia: string) {
    const pago = await this.buscarPago(referencia);
    if (!pago) return { estado: 'pendiente' as const };
    return {
      estado: traducirEstado(pago.status),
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
