// Puertos del servidor MCP: el dominio (las herramientas) no conoce HTTP ni las URLs de los
// servicios. Solo hay lecturas del catálogo público (ESC-ASI-03): no existe ningún puerto de
// escritura ni de pedidos, pagos o datos personales.

export interface ProductoEncontrado {
  productoId: string;
  titulo: string;
  descripcion: string;
  precio: number; // del índice de búsqueda; el vigente lo da obtener_producto
  estado: 'disponible' | 'agotado' | 'no_disponible';
  categoriaId: string | null;
}

export interface FiltrosBusqueda {
  texto: string;
  categoriaId?: string;
  precioMin?: number;
  precioMax?: number;
  soloConStock: boolean;
  limite: number;
}

// API de svc-busqueda (contratos/apis/busqueda.v1.yaml)
export interface BusquedaProductos {
  buscar(filtros: FiltrosBusqueda, correlationId: string): Promise<ProductoEncontrado[]>;
  // null si el producto no está en el índice
  similares(
    productoId: string,
    limite: number,
    correlationId: string,
  ): Promise<ProductoEncontrado[] | null>;
}

// API de precio y stock de svc-catalogo (contratos/apis/precios-stock.v1.yaml), sin caché
export interface PrecioStockVigente {
  productoId: string;
  precio: string;
  moneda: 'PEN';
  stockDisponible: number;
  estado: 'disponible' | 'agotado' | 'no_disponible';
}

export interface CategoriaCatalogo {
  id: string;
  nombre: string;
  padreId: string | null;
  hijas?: CategoriaCatalogo[];
}

export interface CatalogoPublico {
  preciosStock(productoIds: string[], correlationId: string): Promise<PrecioStockVigente[]>;
  categorias(correlationId: string): Promise<CategoriaCatalogo[]>;
}
