import {
  ESTRATEGIAS_ORDEN,
  TAMANO_PAGINA,
  type ConsultaBusqueda,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from '../../../dominio/busqueda';
import type { DocumentoCatalogo, FuenteCatalogo, IndiceProductos } from '../../../dominio/puertos';

const normalizar = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Índice en memoria con la misma semántica que el adaptador de OpenSearch (pruebas y demo).
export class IndiceMemoria implements IndiceProductos {
  readonly documentos = new Map<string, DocumentoProducto>();
  // Versión más alta vista por producto (incluye borrados), como la versión externa de OpenSearch
  private readonly versiones = new Map<string, number>();

  async buscar(c: ConsultaBusqueda): Promise<ResultadoBusqueda> {
    const palabras = normalizar(c.texto).split(/\s+/).filter(Boolean);
    const filtrados = [...this.documentos.values()].filter((d) => {
      const texto = normalizar(`${d.titulo} ${d.descripcion}`);
      return (
        palabras.every((p) => texto.includes(p)) &&
        (c.precioMin === undefined || d.precio >= c.precioMin) &&
        (c.precioMax === undefined || d.precio <= c.precioMax)
      );
    });
    // Conteo por filtro antes de aplicar la categoría (facetas)
    const conteoPorCategoria: Record<string, number> = {};
    for (const d of filtrados) {
      if (d.categoriaId)
        conteoPorCategoria[d.categoriaId] = (conteoPorCategoria[d.categoriaId] ?? 0) + 1;
    }
    const resultado = filtrados
      .filter((d) => !c.categoriaId || d.categoriaId === c.categoriaId)
      .sort(ESTRATEGIAS_ORDEN[c.orden]);
    const inicio = (c.pagina - 1) * TAMANO_PAGINA;
    return {
      total: resultado.length,
      pagina: c.pagina,
      items: resultado.slice(inicio, inicio + TAMANO_PAGINA),
      conteoPorCategoria,
    };
  }

  async sugerir(prefijo: string, limite: number): Promise<string[]> {
    const p = normalizar(prefijo);
    return [...this.documentos.values()]
      .map((d) => d.titulo)
      .filter((t) =>
        normalizar(t)
          .split(/\s+/)
          .some((palabra) => palabra.startsWith(p)),
      )
      .slice(0, limite);
  }

  async indexar(documento: DocumentoProducto): Promise<boolean> {
    if ((this.versiones.get(documento.productoId) ?? 0) >= documento.version) return false;
    this.versiones.set(documento.productoId, documento.version);
    this.documentos.set(documento.productoId, { ...documento });
    return true;
  }

  async eliminar(productoId: string, version: number): Promise<boolean> {
    if ((this.versiones.get(productoId) ?? 0) > version) return false;
    this.versiones.set(productoId, version);
    return this.documentos.delete(productoId);
  }

  async reconstruir(lotes: AsyncIterable<DocumentoProducto[]>): Promise<number> {
    const nuevos = new Map<string, DocumentoProducto>();
    for await (const lote of lotes) lote.forEach((d) => nuevos.set(d.productoId, d));
    this.documentos.clear();
    nuevos.forEach((d, id) => {
      this.documentos.set(id, d);
      this.versiones.set(id, d.version);
    });
    return nuevos.size;
  }
}

export class CatalogoMemoria implements FuenteCatalogo {
  constructor(readonly productos: DocumentoCatalogo[] = []) {}

  async porIds(ids: string[]): Promise<DocumentoCatalogo[]> {
    return this.productos.filter((p) => ids.includes(p.productoId));
  }

  async pagina(numero: number, tamano: number): Promise<DocumentoCatalogo[]> {
    return this.productos.slice((numero - 1) * tamano, numero * tamano);
  }
}
