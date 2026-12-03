import type { DocumentoProducto } from './busqueda';
import type { GeneradorEmbeddings } from './puertos';

// Embeddings de producto (ADR-CAT-10): Titan Text Embeddings v2 con 1024 dimensiones, HNSW con
// similitud coseno en el campo `embedding` del índice `productos`.
export const DIMENSIONES_EMBEDDING = 1024;
// Si el generador no responde en 2 s, el producto se indexa sin vector (ESC-CAT-14)
export const TIEMPO_LIMITE_EMBEDDING_MS = 2000;

// Texto que representa al producto: título, descripción y categoría (el índice no guarda
// atributos aparte; si los tuviera, se agregan aquí).
export function textoParaEmbedding(
  d: Pick<DocumentoProducto, 'titulo' | 'descripcion' | 'categoriaId'>,
): string {
  return [d.titulo, d.descripcion, d.categoriaId ? `Categoría: ${d.categoriaId}` : '']
    .map((parte) => parte?.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 8000);
}

export type ResultadoEmbedding = 'ok' | 'error' | 'sin_generador';

// Llama al generador con tiempo límite. Nunca lanza: si falla, devuelve undefined y la indexación
// o la búsqueda siguen sin vector (degradación de ADR-CAT-10).
export async function intentarEmbedding(
  generador: GeneradorEmbeddings | undefined,
  texto: string,
  alTerminar: (resultado: ResultadoEmbedding, error?: unknown) => void = () => {},
  tiempoLimiteMs = TIEMPO_LIMITE_EMBEDDING_MS,
): Promise<number[] | undefined> {
  if (!generador || !texto.trim()) {
    alTerminar('sin_generador');
    return undefined;
  }
  const control = new AbortController();
  let temporizador: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => {
      control.abort();
      rechazar(new Error(`El generador de embeddings no respondió en ${tiempoLimiteMs} ms`));
    }, tiempoLimiteMs);
  });
  try {
    const vector = await Promise.race([generador.generar(texto, control.signal), limite]);
    if (vector.length !== DIMENSIONES_EMBEDDING) {
      throw new Error(`Embedding de ${vector.length} dimensiones (se esperaban 1024)`);
    }
    alTerminar('ok');
    return vector;
  } catch (err) {
    alTerminar('error', err);
    return undefined;
  } finally {
    clearTimeout(temporizador);
  }
}

export function similitudCoseno(a: number[], b: number[]): number {
  let punto = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    punto += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? punto / Math.sqrt(na * nb) : 0;
}
