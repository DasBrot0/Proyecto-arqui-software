import { SolicitudInvalidaError } from './errores';

// Búsqueda básica de respaldo (ESC-CAT-01, degradación en cascada; docs/busqueda/README.md).
// svc-busqueda la usa solo cuando OpenSearch no responde y no tiene el resultado en caché. Es más
// lenta y más simple que la del índice: todas las palabras deben aparecer en el título o la
// descripción (sin distinguir mayúsculas ni tildes), sin tolerancia a errores de tipeo, sin
// conteo por categoría y sin búsqueda híbrida.

export const ORDENES_BASICA = ['relevancia', 'precio_asc', 'precio_desc', 'mas_vendidos'] as const;
export type OrdenBasica = (typeof ORDENES_BASICA)[number];

// Palabras de 1 letra no sirven al índice de trigramas (recorrerían todos los productos) y más de
// 5 palabras encarecen la consulta sin mejorar el resultado.
export const MINIMO_LETRAS_PALABRA = 2;
export const MAXIMO_PALABRAS = 5;
export const MAXIMO_POR_PAGINA = 24;
export const LARGO_MAXIMO_TEXTO = 100;

export interface FiltroBusquedaBasica {
  palabras: string[]; // normalizadas: minúsculas y sin tildes
  categoriaId?: string;
  precioMin?: number;
  precioMax?: number;
  soloConStock: boolean;
  orden: OrdenBasica;
  pagina: number;
  tamano: number;
}

// Igual que la función texto_busqueda() de la migración 004: minúsculas y sin tildes
export const normalizarTexto = (texto: string) =>
  texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const numero = (valor: unknown, campo: string): number | undefined => {
  if (valor === undefined || valor === '') return undefined;
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 0) throw new SolicitudInvalidaError(`${campo} inválido`);
  return n;
};

export function interpretarBusquedaBasica(p: Record<string, unknown>): FiltroBusquedaBasica {
  const texto = typeof p.q === 'string' ? p.q.slice(0, LARGO_MAXIMO_TEXTO) : '';
  const palabras = [
    ...new Set(
      normalizarTexto(texto)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length >= MINIMO_LETRAS_PALABRA),
    ),
  ].slice(0, MAXIMO_PALABRAS);
  const orden = (p.orden ?? 'relevancia') as OrdenBasica;
  if (!ORDENES_BASICA.includes(orden)) {
    throw new SolicitudInvalidaError(`orden debe ser uno de: ${ORDENES_BASICA.join(', ')}`);
  }
  const categoriaId = typeof p.categoria === 'string' && p.categoria ? p.categoria : undefined;
  if (categoriaId && !UUID.test(categoriaId)) {
    throw new SolicitudInvalidaError('categoria debe ser un UUID');
  }
  const precioMin = numero(p.precioMin, 'precioMin');
  const precioMax = numero(p.precioMax, 'precioMax');
  if (precioMin !== undefined && precioMax !== undefined && precioMin > precioMax) {
    throw new SolicitudInvalidaError('precioMin no puede ser mayor que precioMax');
  }
  const pagina = numero(p.pagina, 'pagina') ?? 1;
  const tamano = numero(p.limite, 'limite') ?? MAXIMO_POR_PAGINA;
  if (!Number.isInteger(pagina) || pagina < 1) {
    throw new SolicitudInvalidaError('pagina debe ser un entero mayor que 0');
  }
  if (!Number.isInteger(tamano) || tamano < 1 || tamano > MAXIMO_POR_PAGINA) {
    throw new SolicitudInvalidaError(`limite debe ser un entero entre 1 y ${MAXIMO_POR_PAGINA}`);
  }
  return {
    palabras,
    categoriaId,
    precioMin,
    precioMax,
    soloConStock: p.soloConStock === 'true' || p.soloConStock === true,
    orden,
    pagina,
    tamano,
  };
}

// Bulkhead (compartimento): como mucho `maximo` búsquedas básicas a la vez. Cuando OpenSearch cae,
// todo el tráfico de búsqueda que no está en caché llega aquí; sin este límite podría ocupar las
// conexiones de PostgreSQL que necesitan la ficha, el checkout (precios-stock) y los eventos.
// Si está lleno no se encola: se rechaza al instante y la web pasa a la navegación por categorías.
export class Compartimento {
  private enCurso = 0;

  constructor(readonly maximo: number) {}

  get ocupados(): number {
    return this.enCurso;
  }

  async ejecutar<T>(fn: () => Promise<T>): Promise<T> {
    if (this.enCurso >= this.maximo) throw new SaturadoError('Búsqueda básica saturada');
    this.enCurso++;
    try {
      return await fn();
    } finally {
      this.enCurso--;
    }
  }
}

// El respaldo está lleno: 503 con Retry-After (svc-busqueda pasa al último nivel de la cascada)
export class SaturadoError extends Error {}
