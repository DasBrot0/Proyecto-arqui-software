import type { ConsultaBusqueda, DocumentoProducto, ResultadoBusqueda } from './busqueda';

// Puerto hacia el motor de búsqueda (OpenSearch en AWS; memoria en pruebas).
export interface IndiceProductos {
  buscar(consulta: ConsultaBusqueda): Promise<ResultadoBusqueda>;
  sugerir(prefijo: string, limite: number): Promise<string[]>;
  // Versión externa: un documento con versión menor o igual a la indexada se ignora (duplicados
  // y eventos tardíos no sobrescriben uno más nuevo). Devuelve false si se ignoró.
  indexar(documento: DocumentoProducto): Promise<boolean>;
  eliminar(productoId: string, version: number): Promise<boolean>;
  // Crea un índice nuevo con todos los documentos y cambia el alias al terminar
  reconstruir(documentos: AsyncIterable<DocumentoProducto[]>): Promise<number>;
}

export interface DocumentoCatalogo extends Omit<DocumentoProducto, 'precio'> {
  precio: string;
  visible: boolean;
}

// Puerto hacia la API interna de exportación de svc-catalogo.
export interface FuenteCatalogo {
  porIds(ids: string[]): Promise<DocumentoCatalogo[]>;
  pagina(numero: number, tamano: number): Promise<DocumentoCatalogo[]>;
}
