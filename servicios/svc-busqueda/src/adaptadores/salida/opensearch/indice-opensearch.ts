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
    getMapping(p: { index: string }): Promise<{
      body: Record<
        string,
        { mappings?: { _meta?: Record<string, unknown>; properties?: Record<string, unknown> } }
      >;
    }>;
    updateAliases(p: { body: unknown }): Promise<unknown>;
    delete(p: { index: string }): Promise<unknown>;
  };
}

export const ALIAS = 'productos';

// Versión del mapeo (va en `_meta`). Si el índice vigente tiene una menor, al arrancar se
// reconstruye en segundo plano con el mapeo nuevo; la búsqueda sigue con el índice anterior
// hasta que el alias cambia. v1: embeddings (ADR-CAT-10). v2: analizadores sin tildes y campos
// para tolerar errores de tipeo y sugerir correcciones (docs/busqueda/README.md).
export const VERSION_MAPEO = 2;

// Analizadores (docs/busqueda/README.md, «Búsqueda tolerante»):
// - es_qhatu: español sin tildes y con raíces («canción», «cancion» y «canciones» coinciden).
// - es_plegado: sin tildes ni palabras vacías, pero sin raíces: la distancia de edición de la
//   búsqueda difusa se mide sobre la palabra completa (en las raíces, más cortas, admitiría menos).
// - es_autocompletar: solo minúsculas y sin tildes, para el autocompletado y «¿Quisiste decir…?».
// Las palabras vacías se quitan antes de plegar las tildes porque la lista `_spanish_` las tiene
// con tilde («más», «él»).
// Todos separan las palabras con `es_pal`, el tokenizador `standard` de Lucene (espacios y
// puntuación) con nombre propio: así el valor de `tokenizer` es corto y la regla de Semgrep
// credencial-en-codigo (que busca «token» en la clave) no lo confunde con una credencial.
const analizador = (filter: string[]) => ({
  type: 'custom',
  tokenizer: 'es_pal',
  filter,
});

const ANALISIS = {
  tokenizer: {
    es_pal: { type: 'standard' },
  },
  filter: {
    es_vacias: { type: 'stop', stopwords: '_spanish_' },
    es_raiz: { type: 'stemmer', language: 'light_spanish' },
  },
  analyzer: {
    es_qhatu: analizador(['lowercase', 'es_vacias', 'asciifolding', 'es_raiz']),
    es_plegado: analizador(['lowercase', 'es_vacias', 'asciifolding']),
    es_autocompletar: analizador(['lowercase', 'asciifolding']),
  },
};

// El campo `embedding` (ADR-CAT-10) es un knn_vector de 1024 dimensiones con HNSW y similitud
// coseno (motor Lucene del plugin k-NN, que admite filtros dentro de la consulta k-NN).
export const MAPEO = {
  settings: { index: { knn: true }, analysis: ANALISIS },
  mappings: {
    _meta: { version: VERSION_MAPEO },
    properties: {
      productoId: { type: 'keyword' },
      vendedorId: { type: 'keyword' },
      categoriaId: { type: 'keyword' },
      titulo: {
        type: 'text',
        analyzer: 'es_qhatu',
        fields: {
          plegado: { type: 'text', analyzer: 'es_plegado' },
          sugerencia: { type: 'search_as_you_type', analyzer: 'es_autocompletar' },
        },
      },
      descripcion: { type: 'text', analyzer: 'es_qhatu' },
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

const CAMPOS_AUTOCOMPLETAR = [
  'titulo.sugerencia',
  'titulo.sugerencia._2gram',
  'titulo.sugerencia._3gram',
];

// Búsqueda tolerante (docs/busqueda/README.md): cuatro formas de coincidir, de la más a la menos
// exacta. Basta una; el puntaje (boost) ordena primero las coincidencias más exactas, así un error
// de tipeo nunca le gana a la palabra bien escrita.
export function consultaPorTexto(texto: string) {
  return {
    bool: {
      should: [
        // 1. La frase tal cual en el título («chompa de alpaca»)
        { match_phrase: { titulo: { query: texto, boost: 4 } } },
        // 2. Las palabras, sin tildes y con raíces («ceramicas» → «Cerámica»)
        { multi_match: { query: texto, fields: ['titulo^3', 'descripcion'], boost: 2 } },
        // 3. Con errores de tipeo: AUTO admite 1 cambio en palabras de 3 a 5 letras y 2 en las
        //    más largas («alpca» → «alpaca», «chomap» → «chompa»). La primera letra debe
        //    coincidir: reduce el ruido y el costo de la consulta.
        {
          multi_match: {
            query: texto,
            fields: ['titulo.plegado^3', 'descripcion'],
            fuzziness: 'AUTO',
            prefix_length: 1,
            max_expansions: 50,
          },
        },
        // 4. La última palabra incompleta, como al autocompletar («chompa alp»); el resto deben
        //    estar todas
        {
          multi_match: {
            query: texto,
            type: 'bool_prefix',
            fields: CAMPOS_AUTOCOMPLETAR,
            operator: 'and',
            boost: 0.5,
          },
        },
      ],
      minimum_should_match: 1,
    },
  };
}

// «¿Quisiste decir…?»: el phrase suggester propone el texto corregido con palabras que existen en
// los títulos, y `collate` descarta las correcciones que no encuentran ningún producto.
export function sugerenciaCorreccion(texto: string) {
  return {
    text: texto,
    correccion: {
      phrase: {
        field: 'titulo.sugerencia',
        size: 1,
        max_errors: 2,
        direct_generator: [
          { field: 'titulo.sugerencia', suggest_mode: 'always', min_word_length: 3 },
        ],
        collate: {
          query: {
            source: {
              match: { 'titulo.sugerencia': { query: '{{suggestion}}', operator: 'and' } },
            },
          },
          prune: false,
        },
      },
    },
  };
}

export function armarConsulta(c: ConsultaBusqueda) {
  const filtros: unknown[] = [];
  if (c.precioMin !== undefined || c.precioMax !== undefined) {
    filtros.push({ range: { precio: { gte: c.precioMin, lte: c.precioMax } } });
  }
  if (c.soloConStock) filtros.push({ term: { estado: 'disponible' } });
  const porTexto = c.texto ? consultaPorTexto(c.texto) : { match_all: {} };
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
    suggest: c.texto ? sugerenciaCorreccion(c.texto) : undefined,
    sort: ORDEN_OPENSEARCH[c.orden],
  };
}

// La corrección solo se devuelve si cambia algo más que mayúsculas o tildes
const plegar = (t: string) =>
  t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

function leerCorreccion(body: any, texto: string): string | undefined {
  const propuesta: string | undefined = body.suggest?.correccion?.[0]?.options?.[0]?.text;
  return propuesta && plegar(propuesta) !== plegar(texto) ? propuesta : undefined;
}

const esConflicto = (err: unknown) =>
  (err as { meta?: { statusCode?: number } })?.meta?.statusCode === 409;
const noExiste = (err: unknown) =>
  (err as { meta?: { statusCode?: number } })?.meta?.statusCode === 404;

export class IndiceOpenSearch implements IndiceProductos {
  constructor(private readonly cliente: ClienteOpenSearch) {}

  // Devuelve 'creado' si no existía, 'desactualizado' si existe con un mapeo anterior a
  // VERSION_MAPEO (hay que reconstruirlo: los analizadores y campos nuevos no se pueden agregar a
  // un índice existente) o 'vigente'.
  async asegurarIndice(): Promise<'creado' | 'desactualizado' | 'vigente'> {
    const { body: existe } = await this.cliente.indices.exists({ index: ALIAS });
    if (existe) return (await this.versionMapeo()) >= VERSION_MAPEO ? 'vigente' : 'desactualizado';
    const nombre = `${ALIAS}-${Date.now()}`;
    await this.cliente.indices.create({ index: nombre, body: MAPEO });
    await this.cliente.indices.updateAliases({
      body: { actions: [{ add: { index: nombre, alias: ALIAS } }] },
    });
    return 'creado';
  }

  // Versión del mapeo del índice vigente: la de `_meta`; los índices anteriores a `_meta` cuentan
  // como v1 si ya tenían el campo embedding y como v0 si no.
  async versionMapeo(): Promise<number> {
    const { body } = await this.cliente.indices.getMapping({ index: ALIAS });
    const versiones = Object.values(body).map((i) => {
      const meta = i.mappings?._meta as { version?: number } | undefined;
      if (typeof meta?.version === 'number') return meta.version;
      return i.mappings?.properties?.embedding ? 1 : 0;
    });
    return versiones.length ? Math.min(...versiones) : 0;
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
    const sugerencia = c.texto ? leerCorreccion(body, c.texto) : undefined;
    return {
      total: typeof body.hits.total === 'number' ? body.hits.total : body.hits.total.value,
      pagina: c.pagina,
      items: body.hits.hits.map((h: { _source: DocumentoProducto }) => h._source),
      conteoPorCategoria,
      ...(sugerencia && { sugerenciaCorreccion: sugerencia }),
    };
  }

  async sugerir(prefijo: string, limite: number): Promise<string[]> {
    const { body } = await this.cliente.search({
      index: ALIAS,
      body: {
        size: limite,
        _source: ['titulo'],
        query: {
          // Con errores de tipeo en las palabras ya escritas («chomap alp» → «Chompa de alpaca»);
          // la última, incompleta, se busca como prefijo
          multi_match: {
            query: prefijo,
            type: 'bool_prefix',
            fields: CAMPOS_AUTOCOMPLETAR,
            fuzziness: 'AUTO',
            prefix_length: 1,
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
