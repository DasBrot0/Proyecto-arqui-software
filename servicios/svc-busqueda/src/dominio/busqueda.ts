// Modelo de búsqueda: copia desnormalizada y de solo lectura del catálogo (ADR-CAT-02, ADR-CAT-06).

export const TAMANO_PAGINA = 24;
export const MINIMO_SUGERENCIA = 3;
// Productos similares: máximo 10 por consulta (ADR-CAT-10)
export const MAXIMO_SIMILARES = 10;

export interface DocumentoProducto {
  productoId: string;
  vendedorId: string;
  categoriaId: string | null;
  titulo: string;
  descripcion: string;
  precio: number;
  estado: 'disponible' | 'agotado' | 'no_disponible';
  unidadesVendidas: number;
  version: number;
  // Embedding del producto (ADR-CAT-10): ausente si el generador falló al indexar. Nunca se
  // devuelve en las respuestas de la API.
  embedding?: number[];
}

export type CriterioOrden = 'relevancia' | 'precio_asc' | 'precio_desc' | 'mas_vendidos';

// `texto`: solo palabras (BM25), comportamiento original. `hibrido`: texto + k-NN sobre el
// embedding del texto buscado, con los mismos filtros (ADR-CAT-10).
export type ModoBusqueda = 'texto' | 'hibrido';

export interface ConsultaBusqueda {
  texto: string;
  categoriaId?: string;
  precioMin?: number;
  precioMax?: number;
  orden: CriterioOrden;
  pagina: number;
  modo: ModoBusqueda;
  soloConStock: boolean;
  limite: number; // resultados por página (máximo y valor por defecto: 24)
  vector?: number[]; // embedding del texto (solo modo híbrido y si el generador respondió)
}

// Nivel de la degradación en cascada que respondió (ESC-CAT-01; docs/busqueda/README.md):
// `completo` = OpenSearch; `cache` = última copia buena del mismo resultado (Redis);
// `basico` = búsqueda simple sobre PostgreSQL en svc-catalogo. Si ninguno responde: 503.
export type ModoRespuesta = 'completo' | 'cache' | 'basico';

export interface ResultadoBusqueda {
  total: number;
  pagina: number;
  items: DocumentoProducto[];
  conteoPorCategoria: Record<string, number>;
  modo?: ModoRespuesta;
  // Solo en modo `cache`: cuándo se guardó la copia (ISO 8601)
  copiaDe?: string;
  // Solo en modos degradados: segundos hasta que conviene volver a intentar la búsqueda completa
  reintentarEn?: number;
  // «¿Quisiste decir…?» (suggester de OpenSearch): el texto corregido si hay uno mejor
  sugerenciaCorreccion?: string;
}

// Clave de la caché de resultados: la consulta ya interpretada (sin el vector), con el texto en
// minúsculas y sin espacios repetidos para que «Chompa » y «chompa» compartan la copia.
export function claveConsulta(c: ConsultaBusqueda): string {
  const { vector: _v, ...resto } = c;
  return JSON.stringify({ ...resto, texto: c.texto.toLowerCase().replace(/\s+/g, ' ') });
}

export class SolicitudInvalidaError extends Error {}
export class NoEncontradoError extends Error {}
// El índice no responde: la búsqueda pasa a modo degradado (503) sin afectar al resto (ESC-CAT-01)
export class BusquedaDegradadaError extends Error {}

// Cada criterio de orden es una estrategia registrada por nombre (ADR-TAC-CAT-10): agregar uno no
// cambia el contrato de la API.
export const ESTRATEGIAS_ORDEN: Record<
  CriterioOrden,
  (a: DocumentoProducto, b: DocumentoProducto) => number
> = {
  relevancia: () => 0,
  precio_asc: (a, b) => a.precio - b.precio,
  precio_desc: (a, b) => b.precio - a.precio,
  mas_vendidos: (a, b) => b.unidadesVendidas - a.unidadesVendidas,
};

const numero = (valor: unknown, campo: string): number | undefined => {
  if (valor === undefined || valor === '') return undefined;
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 0) throw new SolicitudInvalidaError(`${campo} inválido`);
  return n;
};

export function interpretarConsulta(parametros: Record<string, unknown>): ConsultaBusqueda {
  const texto = typeof parametros.q === 'string' ? parametros.q.trim().slice(0, 100) : '';
  const orden = (parametros.orden ?? 'relevancia') as CriterioOrden;
  if (!(orden in ESTRATEGIAS_ORDEN)) {
    throw new SolicitudInvalidaError(
      `orden debe ser uno de: ${Object.keys(ESTRATEGIAS_ORDEN).join(', ')}`,
    );
  }
  const precioMin = numero(parametros.precioMin, 'precioMin');
  const precioMax = numero(parametros.precioMax, 'precioMax');
  if (precioMin !== undefined && precioMax !== undefined && precioMin > precioMax) {
    throw new SolicitudInvalidaError('precioMin no puede ser mayor que precioMax');
  }
  const pagina = Math.max(1, Math.floor(numero(parametros.pagina, 'pagina') ?? 1));
  const modo = (parametros.modo ?? 'texto') as ModoBusqueda;
  if (modo !== 'texto' && modo !== 'hibrido') {
    throw new SolicitudInvalidaError('modo debe ser texto o hibrido');
  }
  return {
    texto,
    categoriaId: typeof parametros.categoria === 'string' ? parametros.categoria : undefined,
    precioMin,
    precioMax,
    orden,
    pagina,
    modo,
    soloConStock: parametros.soloConStock === 'true' || parametros.soloConStock === true,
    limite: interpretarLimite(parametros.limite, TAMANO_PAGINA),
  };
}

// Entero entre 1 y `maximo`; sin valor, `maximo`.
export function interpretarLimite(valor: unknown, maximo: number): number {
  const n = numero(valor, 'limite');
  if (n === undefined) return maximo;
  if (!Number.isInteger(n) || n < 1 || n > maximo) {
    throw new SolicitudInvalidaError(`limite debe ser un entero entre 1 y ${maximo}`);
  }
  return n;
}

// Las respuestas de la API nunca incluyen el vector (1024 números por producto)
export function sinEmbedding({ embedding: _e, ...documento }: DocumentoProducto) {
  return documento;
}
