import { aCentimos, aSoles } from '../../../dominio/dinero';
import type {
  CatalogoPreciosStock,
  CotizadorEnvios,
  ItemCarrito,
  PrecioStock,
  ResultadoCobro,
  ServicioCobros,
  SolicitudCobro,
} from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';
import { cotizacionRespaldo } from '../../../observabilidad/metricas';

// Clientes REST hacia las APIs /v1 de otros módulos, con tiempo de espera (ESC-PED-01).
type Fetch = typeof fetch;

async function postJson<T>(
  url: string,
  cuerpo: unknown,
  timeoutMs: number,
  fetchFn: Fetch,
  cabeceras: Record<string, string> = {},
): Promise<T> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...cabeceras },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${url} respondió ${res.status}`);
  return (await res.json()) as T;
}

// ESC-PED-05 · ADR-TAC-PED-05 · ADR-CAT-03: precio y stock vigentes de la fuente oficial (sin caché).
export class ClienteCatalogo implements CatalogoPreciosStock {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 1000,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async consultar(productoIds: string[]): Promise<PrecioStock[]> {
    const { items } = await postJson<{ items: PrecioStock[] }>(
      `${this.baseUrl}/v1/precios-stock/consultas`,
      { productoIds },
      this.timeoutMs,
      this.fetchFn,
    );
    return items;
  }
}

// ESC-PED-01 (Disponibilidad) · ADR-TAC-PED-01 (degradación) · DEC-44 (9.5, iteración 6).
// Si Logística no responde en 800 ms (o responde con error) se usa la tarifa de respaldo por
// distrito (ADR-TAC-PED-01). Las tarifas vienen de la configuración (TARIFAS_RESPALDO); el
// subpedido queda marcado con tarifaRespaldo y se cuenta en pedidos_cotizacion_respaldo_total.
export class ClienteLogistica implements CotizadorEnvios {
  constructor(
    private readonly baseUrl: string,
    private readonly tarifasRespaldo: Record<string, string>,
    private readonly tarifaRespaldoPorDefecto = '15.00',
    private readonly timeoutMs = 800,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async cotizar(distritoOrigen: string, distritoDestino: string, items: ItemCarrito[]) {
    try {
      const r = await postJson<{ costo: string; plazoDias?: number }>(
        `${this.baseUrl}/v1/cotizaciones`,
        { distritoOrigen, distritoDestino, items },
        this.timeoutMs,
        this.fetchFn,
      );
      return {
        costoCentimos: aCentimos(r.costo),
        plazoDias: r.plazoDias ?? 3,
        tarifaRespaldo: false,
      };
    } catch (err) {
      const tarifa = this.tarifasRespaldo[distritoDestino] ?? this.tarifaRespaldoPorDefecto;
      const motivo =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
          ? 'tiempo_agotado'
          : 'error';
      cotizacionRespaldo.inc({ motivo });
      log('warn', 'Cotización no disponible; se usa la tarifa de respaldo', {
        evento: 'cotizacion_respaldo_usada',
        motivo,
        distritoDestino,
        tarifa,
        error: String(err),
      });
      return { costoCentimos: aCentimos(tarifa), plazoDias: 5, tarifaRespaldo: true };
    }
  }
}

export class ClientePagos implements ServicioCobros {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 5000,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  iniciarCobro(s: SolicitudCobro): Promise<ResultadoCobro> {
    return postJson<ResultadoCobro>(
      `${this.baseUrl}/v1/cobros`,
      {
        pedidoId: s.pedidoId,
        monto: aSoles(s.montoCentimos),
        moneda: 'PEN',
        compradorId: s.compradorId,
        subpedidos: s.subpedidos.map((sp) => ({
          subpedidoId: sp.subpedidoId,
          vendedorId: sp.vendedorId,
          monto: aSoles(sp.montoCentimos),
          items: sp.items,
        })),
      },
      this.timeoutMs,
      this.fetchFn,
      // Repetir el cobro con la misma clave devuelve el mismo cobro (no cobra dos veces)
      { 'Idempotency-Key': s.pedidoId },
    );
  }
}
