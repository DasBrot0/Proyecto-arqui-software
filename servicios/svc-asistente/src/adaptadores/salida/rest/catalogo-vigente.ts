import type { CatalogoVigente } from '../../../dominio/puertos';

type Fetch = typeof fetch;

// Adaptador de CatalogoVigente: lote POST /v1/precios-stock/consultas directo a svc-catalogo
// (contratos/apis/precios-stock.v1.yaml, sin caché). Vigente = existe y no está no_disponible;
// los inexistentes no vienen en la respuesta.
export class ClienteCatalogoVigente implements CatalogoVigente {
  constructor(
    private readonly urlBase: string,
    private readonly timeoutMs = 2000,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async vigentes(productoIds: string[], consultaId: string, signal?: AbortSignal) {
    const res = await this.fetchFn(`${this.urlBase}/v1/precios-stock/consultas`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Correlation-Id': consultaId },
      body: JSON.stringify({ productoIds }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
        : AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`svc-catalogo respondió ${res.status}`);
    const { items } = (await res.json()) as { items: { productoId: string; estado: string }[] };
    return new Set(
      items.filter((i) => i.estado !== 'no_disponible').map((i) => i.productoId.toLowerCase()),
    );
  }
}
