import {
  interpretarConsulta,
  MINIMO_SUGERENCIA,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from './busqueda';
import type { EventoDominio } from './eventos';
import type { DocumentoCatalogo, FuenteCatalogo, IndiceProductos } from './puertos';

export interface DatosProductoActualizado {
  productoId: string;
  vendedorId: string;
  version: number;
  estado: string;
  eliminado?: boolean;
}

export function aDocumento(p: DocumentoCatalogo): DocumentoProducto {
  return {
    productoId: p.productoId,
    vendedorId: p.vendedorId,
    categoriaId: p.categoriaId,
    titulo: p.titulo,
    descripcion: p.descripcion,
    precio: Number(p.precio),
    estado: p.estado,
    unidadesVendidas: p.unidadesVendidas,
    version: p.version,
  };
}

export class Buscador {
  constructor(private readonly indice: IndiceProductos) {}

  buscar(parametros: Record<string, unknown>): Promise<ResultadoBusqueda> {
    return this.indice.buscar(interpretarConsulta(parametros));
  }

  // Autocompletado desde el tercer carácter (RF-CAT-13)
  async sugerir(prefijo: unknown): Promise<string[]> {
    const texto = typeof prefijo === 'string' ? prefijo.trim() : '';
    if (texto.length < MINIMO_SUGERENCIA) return [];
    return this.indice.sugerir(texto, 8);
  }
}

// Indexador: consume ProductoActualizado.v1, trae el documento completo de svc-catalogo y lo
// indexa; si el producto ya no es visible, lo quita del índice. No necesita tabla de eventos
// procesados: la versión externa del documento hace que el efecto sea idempotente.
export class Indexador {
  constructor(
    private readonly indice: IndiceProductos,
    private readonly catalogo: FuenteCatalogo,
  ) {}

  async productoActualizado(evento: EventoDominio<DatosProductoActualizado>): Promise<boolean> {
    const { productoId, version, eliminado } = evento.datos;
    if (eliminado) return this.indice.eliminar(productoId, version);
    const [producto] = await this.catalogo.porIds([productoId]);
    if (!producto || !producto.visible) {
      return this.indice.eliminar(productoId, Math.max(version, producto?.version ?? 0));
    }
    return this.indice.indexar(aDocumento(producto));
  }

  // Reconstrucción del índice (RF-CAT-15) desde la exportación paginada de svc-catalogo.
  async reconstruir(tamano = 1000): Promise<number> {
    const catalogo = this.catalogo;
    async function* paginas() {
      for (let numero = 1; ; numero++) {
        const lote = await catalogo.pagina(numero, tamano);
        const visibles = lote.filter((p) => p.visible).map(aDocumento);
        if (visibles.length) yield visibles;
        if (lote.length < tamano) return;
      }
    }
    return this.indice.reconstruir(paginas());
  }
}
