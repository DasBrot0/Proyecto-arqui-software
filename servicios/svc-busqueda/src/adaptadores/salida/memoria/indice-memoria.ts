import {
  ESTRATEGIAS_ORDEN,
  TAMANO_PAGINA,
  type ConsultaBusqueda,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from '../../../dominio/busqueda';
import { similitudCoseno } from '../../../dominio/embeddings';
import type { DocumentoCatalogo, FuenteCatalogo, IndiceProductos } from '../../../dominio/puertos';

const normalizar = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const tokens = (t: string) =>
  normalizar(t)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

// Distancia de edición (Levenshtein) entre dos palabras
function distancia(a: string, b: string): number {
  let previa = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const fila = [i];
    for (let j = 1; j <= b.length; j++) {
      fila[j] = Math.min(
        previa[j] + 1,
        fila[j - 1] + 1,
        previa[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previa = fila;
  }
  return previa[b.length];
}

// Como fuzziness AUTO con prefix_length 1 de OpenSearch: 0 cambios en palabras de 1 o 2 letras,
// 1 en las de 3 a 5 y 2 en las más largas; la primera letra debe coincidir.
const erroresPermitidos = (p: string) => (p.length < 3 ? 0 : p.length <= 5 ? 1 : 2);
const parecida = (p: string, t: string) =>
  t[0] === p[0] && Math.abs(t.length - p.length) <= 2 && distancia(p, t) <= erroresPermitidos(p);

// Índice en memoria con la misma semántica que el adaptador de OpenSearch (pruebas y demo).
// Búsqueda tolerante simplificada: cada palabra coincide si aparece (también como parte de otra,
// así se completan palabras incompletas) o si hay una palabra parecida; las exactas van primero.
export class IndiceMemoria implements IndiceProductos {
  readonly documentos = new Map<string, DocumentoProducto>();
  // Versión más alta vista por producto (incluye borrados), como la versión externa de OpenSearch
  private readonly versiones = new Map<string, number>();

  async buscar(c: ConsultaBusqueda): Promise<ResultadoBusqueda> {
    const palabras = tokens(c.texto);
    // Híbrida: coincide por palabras o por coseno del embedding (umbral 0.2), como el bool should
    // de OpenSearch; los filtros se aplican igual a ambos caminos.
    const porVector = (d: DocumentoProducto) =>
      c.modo === 'hibrido' && c.vector && d.embedding ? similitudCoseno(c.vector, d.embedding) : 0;
    const exactas = (d: DocumentoProducto) => {
      const texto = normalizar(`${d.titulo} ${d.descripcion}`);
      return palabras.filter((p) => texto.includes(p)).length;
    };
    const coincide = (d: DocumentoProducto) => {
      const texto = normalizar(`${d.titulo} ${d.descripcion}`);
      const suyas = tokens(texto);
      return palabras.every((p) => texto.includes(p) || suyas.some((t) => parecida(p, t)));
    };
    const filtrados = [...this.documentos.values()].filter((d) => {
      return (
        (coincide(d) || porVector(d) >= 0.2) &&
        (c.precioMin === undefined || d.precio >= c.precioMin) &&
        (c.precioMax === undefined || d.precio <= c.precioMax) &&
        (!c.soloConStock || d.estado === 'disponible')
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
      .sort((a, b) =>
        c.orden === 'relevancia'
          ? porVector(b) - porVector(a) || exactas(b) - exactas(a)
          : ESTRATEGIAS_ORDEN[c.orden](a, b),
      );
    const tamano = c.limite ?? TAMANO_PAGINA;
    const inicio = (c.pagina - 1) * tamano;
    const sugerencia = this.corregir(palabras);
    return {
      total: resultado.length,
      pagina: c.pagina,
      items: resultado.slice(inicio, inicio + tamano),
      conteoPorCategoria,
      ...(sugerencia && { sugerenciaCorreccion: sugerencia }),
    };
  }

  // «¿Quisiste decir…?»: cambia cada palabra que no está en ningún título por la más parecida que
  // sí está. Sin cambios (o sin palabras parecidas), no propone nada.
  private corregir(palabras: string[]): string | undefined {
    if (!palabras.length) return undefined;
    const vocabulario = new Set([...this.documentos.values()].flatMap((d) => tokens(d.titulo)));
    let cambio = false;
    const corregidas = palabras.map((p) => {
      if (vocabulario.has(p) || p.length < 3) return p;
      const mejor = [...vocabulario]
        .filter((t) => parecida(p, t))
        .sort((a, b) => distancia(p, a) - distancia(p, b))[0];
      if (!mejor) return p;
      cambio = true;
      return mejor;
    });
    return cambio ? corregidas.join(' ') : undefined;
  }

  // k-NN exacto por coseno; si el producto no tiene embedding, cuenta palabras en común
  // (equivalente simple de more_like_this).
  async similares(productoId: string, limite: number): Promise<DocumentoProducto[] | null> {
    const base = this.documentos.get(productoId);
    if (!base) return null;
    const palabrasDe = (d: DocumentoProducto) =>
      new Set(
        normalizar(`${d.titulo} ${d.descripcion}`)
          .split(/\W+/)
          .filter((p) => p.length > 2),
      );
    const propias = palabrasDe(base);
    const puntaje = (d: DocumentoProducto) =>
      base.embedding && d.embedding
        ? similitudCoseno(base.embedding, d.embedding)
        : [...palabrasDe(d)].filter((p) => propias.has(p)).length;
    return [...this.documentos.values()]
      .filter((d) => d.productoId !== productoId && d.estado !== 'no_disponible')
      .map((d) => ({ d, p: puntaje(d) }))
      .filter(({ p }) => p > 0)
      .sort((a, b) => b.p - a.p)
      .slice(0, limite)
      .map(({ d }) => d);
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
