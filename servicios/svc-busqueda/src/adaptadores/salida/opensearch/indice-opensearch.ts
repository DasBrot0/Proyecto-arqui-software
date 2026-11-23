import {
  TAMANO_PAGINA,
  type ConsultaBusqueda,
  type CriterioOrden,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from '../../../dominio/busqueda';
import type { IndiceProductos } from '../../../dominio/puertos';

// Adaptador de OpenSearch (Amazon OpenSearch Service en AWS). Se usa un alias `productos` que
// apunta al índice vigente; la reconstrucción crea uno nuevo y cambia el alias al terminar.

// Subconjunto del cliente @opensearch-project/opensearch que usa el adaptador
export interface ClienteOpenSearch {
  search(p: { index: string; body: unknown }): Promise<{ body: any }>;
  index(p: {
    index: string;
    id: string;
    body: unknown;
    version?: number;
    version_type?: 'external';
  }): Promise<unknown>;
  delete(p: {
    index: string;
    id: string;
    version?: number;
    version_type?: 'external';
  }): Promise<unknown>;
  bulk(p: { body: unknown[]; refresh?: boolean }): Promise<{ body: { errors: boolean } }>;
  indices: {
    exists(p: { index: string }): Promise<{ body: boolean }>;
    create(p: { index: string; body: unknown }): Promise<unknown>;
    getAlias(p: { name: string }): Promise<{ body: Record<string, unknown> }>;
    updateAliases(p: { body: unknown }): Promise<unknown>;
    delete(p: { index: string }): Promise<unknown>;
  };
}

export const ALIAS = 'productos';

export const MAPEO = {
  mappings: {
    properties: {
      productoId: { type: 'keyword' },
      vendedorId: { type: 'keyword' },
      categoriaId: { type: 'keyword' },
      titulo: {
        type: 'text',
        analyzer: 'spanish',
        fields: { sugerencia: { type: 'search_as_you_type' } },
      },
      descripcion: { type: 'text', analyzer: 'spanish' },
      precio: { type: 'scaled_float', scaling_factor: 100 },
      estado: { type: 'keyword' },
      unidadesVendidas: { type: 'integer' },
      version: { type: 'integer' },
    },
  },
};

// Cada criterio de orden se traduce a la cláusula sort de OpenSearch
const ORDEN_OPENSEARCH: Record<CriterioOrden, unknown[]> = {
  relevancia: ['_score'],
  precio_asc: [{ precio: 'asc' }],
  precio_desc: [{ precio: 'desc' }],
  mas_vendidos: [{ unidadesVendidas: 'desc' }],
};

export function armarConsulta(c: ConsultaBusqueda) {
  const filtros: unknown[] = [];
  if (c.precioMin !== undefined || c.precioMax !== undefined) {
    filtros.push({ range: { precio: { gte: c.precioMin, lte: c.precioMax } } });
  }
  return {
    from: (c.pagina - 1) * TAMANO_PAGINA,
    size: TAMANO_PAGINA,
    track_total_hits: true,
    query: {
      bool: {
        must: c.texto
          ? [{ multi_match: { query: c.texto, fields: ['titulo^3', 'descripcion'] } }]
          : [{ match_all: {} }],
        filter: filtros,
      },
    },
    // La categoría se aplica como post_filter para que los conteos por categoría no se pierdan
    post_filter: c.categoriaId ? { term: { categoriaId: c.categoriaId } } : undefined,
    aggs: { categorias: { terms: { field: 'categoriaId', size: 50 } } },
    sort: ORDEN_OPENSEARCH[c.orden],
  };
}

const esConflicto = (err: unknown) =>
  (err as { meta?: { statusCode?: number } })?.meta?.statusCode === 409;
const noExiste = (err: unknown) =>
  (err as { meta?: { statusCode?: number } })?.meta?.statusCode === 404;

export class IndiceOpenSearch implements IndiceProductos {
  constructor(private readonly cliente: ClienteOpenSearch) {}

  async asegurarIndice(): Promise<void> {
    const { body: existe } = await this.cliente.indices.exists({ index: ALIAS });
    if (existe) return;
    const nombre = `${ALIAS}-${Date.now()}`;
    await this.cliente.indices.create({ index: nombre, body: MAPEO });
    await this.cliente.indices.updateAliases({
      body: { actions: [{ add: { index: nombre, alias: ALIAS } }] },
    });
  }

  async buscar(c: ConsultaBusqueda): Promise<ResultadoBusqueda> {
    const { body } = await this.cliente.search({ index: ALIAS, body: armarConsulta(c) });
    const conteoPorCategoria: Record<string, number> = {};
    for (const b of body.aggregations?.categorias?.buckets ?? []) {
      conteoPorCategoria[b.key] = b.doc_count;
    }
    return {
      total: typeof body.hits.total === 'number' ? body.hits.total : body.hits.total.value,
      pagina: c.pagina,
      items: body.hits.hits.map((h: { _source: DocumentoProducto }) => h._source),
      conteoPorCategoria,
    };
  }

  async sugerir(prefijo: string, limite: number): Promise<string[]> {
    const { body } = await this.cliente.search({
      index: ALIAS,
      body: {
        size: limite,
        _source: ['titulo'],
        query: {
          multi_match: {
            query: prefijo,
            type: 'bool_prefix',
            fields: ['titulo.sugerencia', 'titulo.sugerencia._2gram', 'titulo.sugerencia._3gram'],
          },
        },
      },
    });
    return body.hits.hits.map((h: { _source: { titulo: string } }) => h._source.titulo);
  }

  async indexar(d: DocumentoProducto): Promise<boolean> {
    try {
      await this.cliente.index({
        index: ALIAS,
        id: d.productoId,
        body: d,
        version: d.version,
        version_type: 'external',
      });
      return true;
    } catch (err) {
      if (esConflicto(err)) return false; // versión vieja o duplicada: se ignora
      throw err;
    }
  }

  async eliminar(productoId: string, version: number): Promise<boolean> {
    try {
      await this.cliente.delete({
        index: ALIAS,
        id: productoId,
        version,
        version_type: 'external',
      });
      return true;
    } catch (err) {
      if (esConflicto(err) || noExiste(err)) return false;
      throw err;
    }
  }

  async reconstruir(lotes: AsyncIterable<DocumentoProducto[]>): Promise<number> {
    const nuevo = `${ALIAS}-${Date.now()}`;
    await this.cliente.indices.create({ index: nuevo, body: MAPEO });
    let total = 0;
    for await (const lote of lotes) {
      const body = lote.flatMap((d) => [
        {
          index: { _index: nuevo, _id: d.productoId, version: d.version, version_type: 'external' },
        },
        d,
      ]);
      const { body: r } = await this.cliente.bulk({ body });
      if (r.errors) throw new Error('Falló la carga por lotes del índice nuevo');
      total += lote.length;
    }
    // Cambio atómico del alias: la búsqueda nunca se corta
    let anteriores: string[] = [];
    try {
      anteriores = Object.keys((await this.cliente.indices.getAlias({ name: ALIAS })).body);
    } catch (err) {
      if (!noExiste(err)) throw err;
    }
    await this.cliente.indices.updateAliases({
      body: {
        actions: [
          ...anteriores.map((index) => ({ remove: { index, alias: ALIAS } })),
          { add: { index: nuevo, alias: ALIAS } },
        ],
      },
    });
    for (const index of anteriores) await this.cliente.indices.delete({ index });
    return total;
  }
}
