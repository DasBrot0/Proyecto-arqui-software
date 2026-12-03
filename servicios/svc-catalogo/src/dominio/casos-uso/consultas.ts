import {
  aFicha,
  aPrecioStock,
  construirArbol,
  esVisible,
  type FichaProducto,
  type NodoCategoria,
} from '../catalogo';
import { NoEncontradoError, SolicitudInvalidaError } from '../errores';
import { aItemPrecioStock, validarProductoIds, type ItemPrecioStock } from '../precio-stock';
import type { Cache, UnidadDeTrabajo } from '../puertos';
import { validarUuid } from './productos';

// Cache-Aside (patrón cloud de Catálogo, 8.3): claves con prefijo `cat:` en Redis.
// ESC-CAT-03 (rendimiento), iteración 6 del ADD, DEC-45: invalidar al escribir + TTL.
export const TTL_FICHA_SEGUNDOS = 60;
export const TTL_CATEGORIAS_SEGUNDOS = 600;
export const CACHE_CATEGORIAS = 'cat:categorias';
export const TAMANO_PAGINA_CATEGORIA = 24;
export const claveFicha = (productoId: string) => `cat:producto:${productoId}`;

export class ConsultasCatalogo {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly cache: Cache,
  ) {}

  // Ficha de producto: 1) busca en caché; 2) si no está, lee la base y la guarda con TTL de 60 s.
  async ficha(productoId: string): Promise<FichaProducto> {
    const clave = claveFicha(productoId);
    const enCache = await this.cache.obtener<FichaProducto>(clave);
    if (enCache) return enCache;

    const producto = await this.uow.leer((tx) => tx.productos.obtener(productoId));
    if (!producto || !esVisible(producto)) throw new NoEncontradoError('Producto no encontrado');
    const ficha = aFicha(producto);
    await this.cache.guardar(clave, ficha, TTL_FICHA_SEGUNDOS);
    return ficha;
  }

  async categorias(): Promise<NodoCategoria[]> {
    const enCache = await this.cache.obtener<NodoCategoria[]>(CACHE_CATEGORIAS);
    if (enCache) return enCache;
    const arbol = construirArbol(await this.uow.leer((tx) => tx.categorias.listar()));
    await this.cache.guardar(CACHE_CATEGORIAS, arbol, TTL_CATEGORIAS_SEGUNDOS);
    return arbol;
  }

  // Precio y stock para el checkout: NUNCA pasa por la caché (ESC-PED-05, ESC-CAT-07).
  async preciosStock(productoIds: unknown): Promise<ItemPrecioStock[]> {
    const ids = validarProductoIds(productoIds);
    const productos = await this.uow.leer((tx) => tx.productos.buscarPorIds(ids));
    return productos.map((p) => aItemPrecioStock(aPrecioStock(p)));
  }

  // Navegación por categorías (RF-CAT-06): es lo que la web muestra cuando la búsqueda está en modo
  // degradado (ESC-CAT-01). Lee PostgreSQL, no OpenSearch; cada ficha que se abre usa la caché.
  async productosDeCategoria(categoriaId: string, pagina: unknown): Promise<FichaProducto[]> {
    const id = validarUuid(categoriaId, 'categoriaId');
    const numero = Number(pagina ?? 1);
    if (!Number.isInteger(numero) || numero < 1) {
      throw new SolicitudInvalidaError('pagina debe ser un entero mayor que 0');
    }
    const productos = await this.uow.leer((tx) =>
      tx.productos.visiblesPorCategoria(id, numero, TAMANO_PAGINA_CATEGORIA),
    );
    return productos.map(aFicha);
  }

  async misPublicaciones(vendedorId: string): Promise<FichaProducto[]> {
    const productos = await this.uow.leer((tx) => tx.productos.porVendedor(vendedorId));
    return productos.map(aFicha);
  }

  // Exportación interna para svc-busqueda (indexador y reconstrucción del índice, RF-CAT-15).
  async exportar(opciones: { ids?: string[]; pagina?: number; tamano?: number }) {
    const productos = await this.uow.leer((tx) =>
      opciones.ids
        ? tx.productos.buscarPorIds(opciones.ids)
        : tx.productos.listar(opciones.pagina ?? 1, Math.min(opciones.tamano ?? 1000, 1000)),
    );
    return productos.map((p) => ({ ...aFicha(p), visible: esVisible(p) }));
  }
}
