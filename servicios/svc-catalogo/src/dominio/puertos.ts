import type { FiltroBusquedaBasica } from './busqueda-basica';
import type { Categoria, ProductoCatalogo, ReglaModeracion } from './catalogo';
import type { Outbox, RegistroEventosProcesados } from './eventos';

// Puertos (interfaces) que el dominio define y los adaptadores implementan (PostgreSQL, memoria,
// Redis, S3/disco). El dominio nunca importa un adaptador.

export interface RepositorioProductos {
  buscarPorIds(ids: string[]): Promise<ProductoCatalogo[]>;
  obtener(id: string): Promise<ProductoCatalogo | null>;
  porVendedor(vendedorId: string): Promise<ProductoCatalogo[]>;
  listar(pagina: number, tamano: number): Promise<ProductoCatalogo[]>;
  // Navegación por categorías (RF-CAT-06, ESC-CAT-01): solo productos visibles, más recientes primero
  visiblesPorCategoria(
    categoriaId: string,
    pagina: number,
    tamano: number,
  ): Promise<ProductoCatalogo[]>;
  // Búsqueda básica de respaldo (ESC-CAT-01, cascada): solo productos visibles que contienen todas
  // las palabras en el título o la descripción. En PostgreSQL usa el índice de trigramas
  // (004_busqueda_basica.sql) y corta a los 1.5 s.
  buscarTexto(
    filtro: FiltroBusquedaBasica,
  ): Promise<{ total: number; productos: ProductoCatalogo[] }>;
  guardar(producto: ProductoCatalogo): Promise<void>;
  // Descuento atómico sin dejar el stock negativo; devuelve lo que realmente se descontó
  descontarStock(
    id: string,
    cantidad: number,
  ): Promise<{ producto: ProductoCatalogo; descontado: number } | null>;
  reponerStock(id: string, cantidad: number): Promise<ProductoCatalogo | null>;
  ocultarPorVendedor(vendedorId: string): Promise<ProductoCatalogo[]>;
}

export interface RepositorioCategorias {
  listar(): Promise<Categoria[]>;
  obtener(id: string): Promise<Categoria | null>;
  guardar(categoria: Categoria): Promise<void>;
}

export interface MovimientoStock {
  productoId: string;
  cantidad: number;
}

export interface RepositorioMovimientos {
  registrar(
    pedidoId: string,
    productoId: string,
    cantidad: number,
    tipo: 'DESCUENTO' | 'REPOSICION',
  ): Promise<void>;
  // Lo descontado por el pedido que aún no se repuso
  porReponer(pedidoId: string): Promise<MovimientoStock[]>;
}

export interface RepositorioReglas {
  activas(): Promise<ReglaModeracion[]>;
}

export type EstadoCarga = 'PENDIENTE' | 'PROCESANDO' | 'COMPLETADA' | 'CANCELADA' | 'FALLIDA';

export interface ErrorFila {
  fila: number;
  error: string;
}

export interface Carga {
  id: string;
  vendedorId: string;
  archivo: string;
  estado: EstadoCarga;
  cancelar: boolean;
  filasLeidas: number;
  filasValidas: number;
  filasRechazadas: number;
  errores: ErrorFila[];
  creadoEn: Date;
}

export interface ProgresoCarga {
  filasLeidas: number;
  filasValidas: number;
  filasRechazadas: number;
  errores: ErrorFila[];
}

export interface RepositorioCargas {
  crear(carga: Carga): Promise<void>;
  obtener(id: string): Promise<Carga | null>;
  // Toma una carga PENDIENTE y la marca PROCESANDO (FOR UPDATE SKIP LOCKED en PostgreSQL)
  tomarPendiente(): Promise<Carga | null>;
  solicitarCancelacion(id: string): Promise<void>;
  actualizarProgreso(id: string, progreso: ProgresoCarga): Promise<void>;
  guardarFilas(id: string, productos: ProductoCatalogo[]): Promise<void>;
  filasPreparadas(id: string): Promise<ProductoCatalogo[]>;
  descartarFilas(id: string): Promise<void>;
  finalizar(id: string, estado: EstadoCarga): Promise<void>;
}

export interface Transaccion {
  productos: RepositorioProductos;
  categorias: RepositorioCategorias;
  movimientos: RepositorioMovimientos;
  reglas: RepositorioReglas;
  cargas: RepositorioCargas;
  outbox: Outbox;
  eventos: RegistroEventosProcesados;
}

// Unidad de trabajo: todo lo que se hace dentro de `ejecutar` se guarda junto o no se guarda.
export interface UnidadDeTrabajo {
  ejecutar<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T>;
  // Lecturas sin transacción explícita (siempre contra la base principal: precio y stock vigentes)
  leer<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T>;
}

// Caché (Cache-Aside). La implementación nunca lanza: si Redis falla, devuelve null y el caso de
// uso lee de la base (degradación).
export interface Cache {
  obtener<T>(clave: string): Promise<T | null>;
  guardar(clave: string, valor: unknown, ttlSegundos: number): Promise<void>;
  invalidar(...claves: string[]): Promise<void>;
}

export interface Sanitizador {
  limpiar(html: string): string;
}

export interface AlmacenArchivos {
  guardar(clave: string, contenido: string): Promise<void>;
  leer(clave: string): Promise<string>;
}
