// Reglas de la API de precio y stock (contratos/apis/precios-stock.v1.yaml).
// Pedidos confía en este estado para decidir si un producto se puede comprar.

export const MAXIMO_PRODUCTOS_POR_CONSULTA = 50;
export const MONEDA_POR_DEFECTO = 'PEN' as const;

export type EstadoProducto = 'disponible' | 'agotado' | 'no_disponible';

export interface Producto {
  id: string;
  vendedorId?: string;
  precio: number;
  stock: number;
  activo: boolean;
  version: number;
  actualizadoEn: Date;
}

export interface ItemPrecioStock {
  productoId: string;
  precio: string;
  moneda: 'PEN';
  stockDisponible: number;
  estado: EstadoProducto;
  version: number;
  actualizadoEn: string;
  vendedorId?: string; // opcional (cambio compatible): Pedidos divide el carrito por vendedor
}

export class SolicitudInvalidaError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validarProductoIds(productoIds: unknown): string[] {
  if (!Array.isArray(productoIds) || productoIds.length === 0) {
    throw new SolicitudInvalidaError('productoIds debe ser una lista con al menos un elemento');
  }
  if (productoIds.length > MAXIMO_PRODUCTOS_POR_CONSULTA) {
    throw new SolicitudInvalidaError(
      `Se permiten como máximo ${MAXIMO_PRODUCTOS_POR_CONSULTA} productos por consulta`,
    );
  }
  for (const id of productoIds) {
    if (typeof id !== 'string' || !UUID.test(id)) {
      throw new SolicitudInvalidaError(`productoId inválido: ${String(id)}`);
    }
  }
  return productoIds as string[];
}

// Un producto sin stock nunca debe mostrarse como disponible: Pedidos lo vendería sin poder entregarlo.
export function determinarEstado(producto: Pick<Producto, 'stock' | 'activo'>): EstadoProducto {
  if (!producto.activo) return 'no_disponible';
  return producto.stock > 0 ? 'disponible' : 'agotado';
}

// El monto viaja como cadena con 2 decimales para no perder precisión en JSON.
export function formatearPrecio(precio: number): string {
  if (!Number.isFinite(precio) || precio < 0) {
    throw new RangeError(`Precio inválido: ${precio}`);
  }
  return precio.toFixed(2);
}

export function aItemPrecioStock(producto: Producto): ItemPrecioStock {
  return {
    productoId: producto.id,
    precio: formatearPrecio(producto.precio),
    moneda: 'PEN',
    stockDisponible: Math.max(producto.stock, 0),
    estado: determinarEstado(producto),
    version: producto.version,
    actualizadoEn: producto.actualizadoEn.toISOString(),
    ...(producto.vendedorId ? { vendedorId: producto.vendedorId } : {}),
  };
}
