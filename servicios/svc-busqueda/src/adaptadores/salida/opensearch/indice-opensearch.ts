import {
  type ConsultaBusqueda,
  type CriterioOrden,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from '../../../dominio/busqueda';
import { DIMENSIONES_EMBEDDING } from '../../../dominio/embeddings';
import type { IndiceProductos } from '../../../dominio/puertos';

// Adaptador de OpenSearch (Amazon OpenSearch Service en AWS). Se usa un alias `productos` que
// apunta al índice vigente; la reconstrucción crea uno nuevo y cambia el alias al terminar.

// Subconjunto del cliente @opensearch-project/opensearch que usa el adaptador
export interface ClienteOpenSearch {
  search(p: { index: string; body: unknown }): Promise<{ body: any }>;
  get(p: { index: string; id: string }): Promise<{ body: { _source: DocumentoProducto } }>;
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
    getMapping(p: {
      index: string;
    }): Promise<{ body: Record<string, { mappings?: { properties?: Record<string, unknown> } }> }>;
    updateAliases(p: { body: unknown }): Promise<unknown>;
    delete(p: { index: string }): Promise<unknown>;
  };
}

export const ALIAS = 'productos';

// El campo `embedding` (ADR-CAT-10) es un knn_vector de 1024 dimensiones con HNSW y similitud
// coseno (motor Lucene del plugin k-NN, que admite filtros dentro de la consulta k-NN).
export const MAPEO = {
  settings: { index: { knn: true } },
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
      embedding: {
        type: 'knn_vector',
        dimension: DIMENSIONES_EMBEDDING,
        method: { name: 'hnsw', space_type: 'cosinesimil', engine: 'lucene' },
      },
    },
  },
};

// El vector nunca sale del índice en las respuestas
const SIN_VECTOR = { excludes: ['embedding'] };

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
  if (c.soloConStock) filtros.push({ term: { estado: 'disponible' } });
  const porTexto = c.texto
    ? { multi_match: { query: c.texto, fields: ['titulo^3', 'descripcion'] } }
    : { match_all: {} };
  // Híbrida (ADR-CAT-10): coincide por palabras O por cercanía del embedding; la consulta k-NN
  // lleva los mismos filtros para que los k vecinos ya cumplan precio y stock.
  const hibrida = c.modo === 'hibrido' && c.vector && c.texto;
  const k = Math.max(50, c.limite * c.pagina);
  const query = hibrida
    ? {
        bool: {
          should: [
            porTexto,
            {
              knn: {
                embedding: {
                  vector: c.vector,
                  k,
                  ...(filtros.length ? { filter: { bool: { filter: filtros } } } : {}),
                },
              },
            },
          ],
          minimum_should_match: 1,
          filter: filtros,
        },
      }
    : { bool: { must: [porTexto], filter: filtros } };
  return {
    from: (c.pagina - 1) * c.limite,
    size: c.limite,
    track_total_hits: true,
    _source: SIN_VECTOR,
    query,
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

  // Devuelve 'creado' si no existía, 'sin_embedding' si existe con el mapeo anterior (hay que
  // reconstruirlo para agregar el campo knn_vector) o 'vigente'.
  async asegurarIndice(): Promise<'creado' | 'sin_embedding' | 'vigente'> {
    const { body: existe } = await this.cliente.indices.exists({ index: ALIAS });
    if (existe) return (await this.tieneEmbedding()) ? 'vigente' : 'sin_embedding';
    const nombre = `${ALIAS}-${Date.now()}`;
    await this.cliente.indices.create({ index: nombre, body: MAPEO });
    await this.cliente.indices.updateAliases({
      body: { actions: [{ add: { index: nombre, alias: ALIAS } }] },
    });
    return 'creado';
  }

  async tieneEmbedding(): Promise<boolean> {
    const { body } = await this.cliente.indices.getMapping({ index: ALIAS });
    return Object.values(body).some((i) => Boolean(i.mappings?.properties?.embedding));
  }

  // k-NN con el embedding del producto; si se indexó sin vector, more_like_this sobre el texto
  // (ESC-CAT-14). Excluye el propio producto y los no disponibles.
  async similares(productoId: string, limite: number): Promise<DocumentoProducto[] | null> {
    let documento: DocumentoProducto;
    try {
      documento = (await this.cliente.get({ index: ALIAS, id: productoId })).body._source;
    } catch (err) {
      if (noExiste(err)) return null;
      throw err;
    }
    const excluir = {
      bool: {
        must_not: [{ ids: { values: [productoId] } }, { term: { estado: 'no_disponible' } }],
      },
    };
    const query = documento.embedding?.length
      ? { knn: { embedding: { vector: documento.embedding, k: limite + 1, filter: excluir } } }
      : {
          bool: {
            must: [
              {
                more_like_this: {
                  fields: ['titulo', 'descripcion'],
                  like: `${documento.titulo} ${documento.descripcion}`,
                  min_term_freq: 1,
                  min_doc_freq: 1,
                },
              },
            ],
            filter: [excluir],
          },
        };
    const { body } = await this.cliente.search({
      index: ALIAS,
      body: { size: limite, _source: SIN_VECTOR, query },
    });
    return body.hits.hits.map((h: { _source: DocumentoProducto }) => h._source);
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
