import CircuitBreaker from 'opossum';
import type { ConsultaBusqueda, ResultadoBusqueda } from '../../../dominio/busqueda';
import { aDocumento } from '../../../dominio/casos-uso';
import type { BusquedaRespaldo, DocumentoCatalogo } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';

// Nivel 3 de la degradación en cascada (ESC-CAT-01; docs/busqueda/README.md): búsqueda básica
// sobre PostgreSQL en svc-catalogo (GET /v1/interno/busqueda-basica, solo red interna).
// Tiene su propio interruptor: si svc-catalogo también está caído o saturado (503 del bulkhead),
// deja de llamarlo por 30 s y la cascada pasa directo al 503 (navegación por categorías), en vez de
// sumar 2.5 s de espera a cada búsqueda.
export const TIMEOUT_BASICA_MS = 2500; // statement_timeout de 1.5 s en PostgreSQL + red

export class ClienteBusquedaBasica implements BusquedaRespaldo {
  private readonly interruptor: CircuitBreaker<[ConsultaBusqueda], ResultadoBusqueda>;
  private readonly timeoutMs: number;

  constructor(
    private readonly urlBase: string,
    opciones: { timeoutMs?: number; esperaReintentoMs?: number; volumenMinimo?: number } = {},
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.timeoutMs = opciones.timeoutMs ?? TIMEOUT_BASICA_MS;
    this.interruptor = new CircuitBreaker((c: ConsultaBusqueda) => this.pedir(c), {
      timeout: this.timeoutMs,
      errorThresholdPercentage: 50,
      resetTimeout: opciones.esperaReintentoMs ?? 30_000,
      volumeThreshold: opciones.volumenMinimo ?? 10,
      rollingCountTimeout: 10_000,
    });
    this.interruptor.on('open', () =>
      log('warn', 'Búsqueda básica no disponible: interruptor abierto hacia svc-catalogo'),
    );
  }

  get abierto(): boolean {
    return this.interruptor.opened;
  }

  buscar(consulta: ConsultaBusqueda): Promise<ResultadoBusqueda> {
    return this.interruptor.fire(consulta);
  }

  private async pedir(c: ConsultaBusqueda): Promise<ResultadoBusqueda> {
    const parametros = new URLSearchParams({
      q: c.texto,
      orden: c.orden,
      pagina: String(c.pagina),
      limite: String(c.limite),
    });
    if (c.categoriaId) parametros.set('categoria', c.categoriaId);
    if (c.precioMin !== undefined) parametros.set('precioMin', String(c.precioMin));
    if (c.precioMax !== undefined) parametros.set('precioMax', String(c.precioMax));
    if (c.soloConStock) parametros.set('soloConStock', 'true');
    const res = await this.fetchFn(`${this.urlBase}/v1/interno/busqueda-basica?${parametros}`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`svc-catalogo respondió ${res.status} a la búsqueda básica`);
    const cuerpo = (await res.json()) as {
      total: number;
      pagina: number;
      items: DocumentoCatalogo[];
    };
    return {
      total: cuerpo.total,
      pagina: cuerpo.pagina,
      items: cuerpo.items.map(aDocumento),
      conteoPorCategoria: {},
    };
  }
}
