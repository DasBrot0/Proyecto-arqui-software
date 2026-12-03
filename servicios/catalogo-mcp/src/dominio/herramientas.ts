import type {
  BusquedaProductos,
  CatalogoPublico,
  CategoriaCatalogo,
  FiltrosBusqueda,
  PrecioStockVigente,
  ProductoEncontrado,
} from './puertos';

// Las cuatro herramientas de solo lectura del catálogo público (8.4, ADR-ASI-01). Agregar una
// herramienta es agregar un método aquí y registrarlo en el servidor MCP: el agente la descubre
// con tools/list sin cambiar svc-asistente (ESC-ASI-01).
export const LIMITE_MAXIMO = 10;

export class ProductoNoEncontradoError extends Error {}

// Resultado compacto para el modelo: menos tokens y nada que no sea público
const DESCRIPCION_MAXIMA = 200;
const resumir = (p: ProductoEncontrado) => ({
  productoId: p.productoId,
  titulo: p.titulo,
  descripcion: p.descripcion.replace(/<[^>]*>/g, '').slice(0, DESCRIPCION_MAXIMA),
  precio: p.precio,
  estado: p.estado,
  categoriaId: p.categoriaId,
});

export class HerramientasCatalogo {
  constructor(
    private readonly busqueda: BusquedaProductos,
    private readonly catalogo: CatalogoPublico,
    private readonly correlationId: string,
  ) {}

  // Búsqueda híbrida (texto + vector + filtros) en svc-busqueda
  async buscarProductos(filtros: FiltrosBusqueda) {
    const limite = Math.min(filtros.limite, LIMITE_MAXIMO);
    const items = await this.busqueda.buscar({ ...filtros, limite }, this.correlationId);
    return { total: items.length, productos: items.slice(0, limite).map(resumir) };
  }

  // Precio, stock y estado vigentes desde la fuente de verdad (no los del índice)
  async obtenerProducto(productoId: string): Promise<PrecioStockVigente> {
    const [item] = await this.catalogo.preciosStock([productoId], this.correlationId);
    if (!item) throw new ProductoNoEncontradoError(`El producto ${productoId} no existe`);
    return {
      productoId: item.productoId,
      precio: item.precio,
      moneda: item.moneda,
      stockDisponible: item.stockDisponible,
      estado: item.estado,
    };
  }

  async productosSimilares(productoId: string, limite: number) {
    const items = await this.busqueda.similares(
      productoId,
      Math.min(limite, LIMITE_MAXIMO),
      this.correlationId,
    );
    if (!items) throw new ProductoNoEncontradoError(`El producto ${productoId} no está indexado`);
    return { productos: items.map(resumir) };
  }

  // Árbol de categorías aplanado: el modelo usa el id como filtro categoriaId
  async listarCategorias() {
    const lista: { categoriaId: string; nombre: string; padreId: string | null }[] = [];
    const recorrer = (nodos: CategoriaCatalogo[]) => {
      for (const n of nodos) {
        lista.push({ categoriaId: n.id, nombre: n.nombre, padreId: n.padreId });
        recorrer(n.hijas ?? []);
      }
    };
    recorrer(await this.catalogo.categorias(this.correlationId));
    return { categorias: lista };
  }
}
