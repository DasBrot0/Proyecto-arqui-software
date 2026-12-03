import type {
  BusquedaProductos,
  CatalogoPublico,
  CategoriaCatalogo,
  FiltrosBusqueda,
  PrecioStockVigente,
  ProductoEncontrado,
} from '../../../dominio/puertos';

type Fetch = typeof fetch;

export class ServicioNoDisponibleError extends Error {}

async function pedir<T>(
  fetchFn: Fetch,
  url: string,
  correlationId: string,
  timeoutMs: number,
  init: RequestInit = {},
): Promise<{ status: number; cuerpo: T | null }> {
  const res = await fetchFn(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'X-Correlation-Id': correlationId,
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) return { status: 404, cuerpo: null };
  if (!res.ok)
    throw new ServicioNoDisponibleError(`${new URL(url).pathname} respondió ${res.status}`);
  return { status: res.status, cuerpo: (await res.json()) as T };
}

// Cliente de svc-busqueda: GET /v1/busqueda?modo=hibrido y GET .../similares
export class ClienteBusqueda implements BusquedaProductos {
  constructor(
    private readonly urlBase: string,
    private readonly timeoutMs = 3000,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async buscar(f: FiltrosBusqueda, correlationId: string): Promise<ProductoEncontrado[]> {
    const q = new URLSearchParams({ q: f.texto, modo: 'hibrido', limite: String(f.limite) });
    if (f.categoriaId) q.set('categoria', f.categoriaId);
    if (f.precioMin !== undefined) q.set('precioMin', String(f.precioMin));
    if (f.precioMax !== undefined) q.set('precioMax', String(f.precioMax));
    if (f.soloConStock) q.set('soloConStock', 'true');
    const { cuerpo } = await pedir<{ items: ProductoEncontrado[] }>(
      this.fetchFn,
      `${this.urlBase}/v1/busqueda?${q}`,
      correlationId,
      this.timeoutMs,
    );
    return cuerpo?.items ?? [];
  }

  async similares(
    productoId: string,
    limite: number,
    correlationId: string,
  ): Promise<ProductoEncontrado[] | null> {
    const { cuerpo } = await pedir<{ items: ProductoEncontrado[] }>(
      this.fetchFn,
      `${this.urlBase}/v1/busqueda/productos/${encodeURIComponent(productoId)}/similares?limite=${limite}`,
      correlationId,
      this.timeoutMs,
    );
    return cuerpo ? cuerpo.items : null;
  }
}

// Cliente de svc-catalogo: precio y stock vigentes (sin caché) y árbol de categorías
export class ClienteCatalogo implements CatalogoPublico {
  constructor(
    private readonly urlBase: string,
    private readonly timeoutMs = 3000,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async preciosStock(productoIds: string[], correlationId: string): Promise<PrecioStockVigente[]> {
    const { cuerpo } = await pedir<{ items: PrecioStockVigente[] }>(
      this.fetchFn,
      `${this.urlBase}/v1/precios-stock/consultas`,
      correlationId,
      this.timeoutMs,
      { method: 'POST', body: JSON.stringify({ productoIds }) },
    );
    return cuerpo?.items ?? [];
  }

  async categorias(correlationId: string): Promise<CategoriaCatalogo[]> {
    const { cuerpo } = await pedir<{ categorias: CategoriaCatalogo[] }>(
      this.fetchFn,
      `${this.urlBase}/v1/categorias`,
      correlationId,
      this.timeoutMs,
    );
    return cuerpo?.categorias ?? [];
  }
}
