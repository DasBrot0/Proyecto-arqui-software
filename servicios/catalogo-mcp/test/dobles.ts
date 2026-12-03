import type {
  BusquedaProductos,
  CatalogoPublico,
  CategoriaCatalogo,
  FiltrosBusqueda,
  PrecioStockVigente,
  ProductoEncontrado,
} from '../src/dominio/puertos';

export const CHOMPA = '11111111-1111-4111-8111-111111111111';
export const CHALINA = '22222222-2222-4222-8222-222222222222';
export const INEXISTENTE = '99999999-9999-4999-8999-999999999999';

export const PRODUCTOS: ProductoEncontrado[] = [
  {
    productoId: CHOMPA,
    titulo: 'Chompa de alpaca',
    descripcion: '<p>Tejida a mano en Puno</p>',
    precio: 59.9,
    estado: 'disponible',
    categoriaId: 'textiles',
  },
  {
    productoId: CHALINA,
    titulo: 'Chalina de alpaca',
    descripcion: 'Suave',
    precio: 30,
    estado: 'disponible',
    categoriaId: 'textiles',
  },
];

export class BusquedaFalsa implements BusquedaProductos {
  readonly llamadas: { filtros?: FiltrosBusqueda; correlationId: string }[] = [];

  async buscar(filtros: FiltrosBusqueda, correlationId: string) {
    this.llamadas.push({ filtros, correlationId });
    return PRODUCTOS.filter(
      (p) => filtros.precioMax === undefined || p.precio <= filtros.precioMax,
    );
  }

  async similares(productoId: string, limite: number, correlationId: string) {
    this.llamadas.push({ correlationId });
    if (productoId === INEXISTENTE) return null;
    return PRODUCTOS.filter((p) => p.productoId !== productoId).slice(0, limite);
  }
}

export class CatalogoFalso implements CatalogoPublico {
  async preciosStock(ids: string[]): Promise<PrecioStockVigente[]> {
    return ids
      .filter((id) => id !== INEXISTENTE)
      .map((productoId) => ({
        productoId,
        precio: '59.90',
        moneda: 'PEN',
        stockDisponible: 12,
        estado: 'disponible',
      }));
  }

  async categorias(): Promise<CategoriaCatalogo[]> {
    return [
      {
        id: 'artesania',
        nombre: 'Artesanía',
        padreId: null,
        hijas: [{ id: 'textiles', nombre: 'Textiles', padreId: 'artesania', hijas: [] }],
      },
    ];
  }
}
