import type { DocumentoCatalogo, FuenteCatalogo } from '../../../dominio/puertos';

// Cliente de la API interna de exportación de svc-catalogo (GET /v1/interno/productos).
export class ClienteCatalogo implements FuenteCatalogo {
  constructor(
    private readonly urlBase: string,
    private readonly timeoutMs = 3000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async pedir(consulta: URLSearchParams): Promise<DocumentoCatalogo[]> {
    const res = await this.fetchFn(`${this.urlBase}/v1/interno/productos?${consulta}`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`svc-catalogo respondió ${res.status}`);
    const cuerpo = (await res.json()) as { items: DocumentoCatalogo[] };
    return cuerpo.items;
  }

  porIds(ids: string[]): Promise<DocumentoCatalogo[]> {
    return this.pedir(new URLSearchParams({ ids: ids.join(',') }));
  }

  pagina(numero: number, tamano: number): Promise<DocumentoCatalogo[]> {
    return this.pedir(new URLSearchParams({ pagina: String(numero), tamano: String(tamano) }));
  }
}
