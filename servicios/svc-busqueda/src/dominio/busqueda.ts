// Modelo de búsqueda: copia desnormalizada y de solo lectura del catálogo (ADR-CAT-02, ADR-CAT-06).

export const TAMANO_PAGINA = 24;
export const MINIMO_SUGERENCIA = 3;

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
}

export type CriterioOrden = 'relevancia' | 'precio_asc' | 'precio_desc' | 'mas_vendidos';

export interface ConsultaBusqueda {
  texto: string;
  categoriaId?: string;
  precioMin?: number;
  precioMax?: number;
  orden: CriterioOrden;
  pagina: number;
}

export interface ResultadoBusqueda {
  total: number;
  pagina: number;
  items: DocumentoProducto[];
  conteoPorCategoria: Record<string, number>;
}

export class SolicitudInvalidaError extends Error {}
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
  return {
    texto,
    categoriaId: typeof parametros.categoria === 'string' ? parametros.categoria : undefined,
    precioMin,
    precioMax,
    orden,
    pagina,
  };
}
