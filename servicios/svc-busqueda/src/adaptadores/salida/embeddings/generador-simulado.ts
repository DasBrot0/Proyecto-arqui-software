import { DIMENSIONES_EMBEDDING } from '../../../dominio/embeddings';
import type { GeneradorEmbeddings } from '../../../dominio/puertos';

// Adaptador simulado y determinista de GeneradorEmbeddings para local y pruebas
// (GENERADOR_EMBEDDINGS=simulado). Usa el "truco del hash": cada palabra (sin tildes, en minúscula
// y sin la s final) y cada trigrama de letras suma ±1 en una de las 1024 posiciones elegida por un
// hash FNV-1a; el vector se normaliza. Mismo texto → mismo vector, y textos que comparten palabras
// quedan cercanos por coseno, que es lo que necesitan la búsqueda híbrida y los similares.
export class GeneradorEmbeddingsSimulado implements GeneradorEmbeddings {
  constructor(private readonly dimensiones = DIMENSIONES_EMBEDDING) {}

  async generar(texto: string): Promise<number[]> {
    return vectorPorHash(texto, this.dimensiones);
  }
}

function fnv1a(texto: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function palabras(texto: string): string[] {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9ñ]+/)
    .filter((p) => p.length > 1)
    .map((p) => (p.length > 3 && p.endsWith('s') ? p.slice(0, -1) : p));
}

export function vectorPorHash(texto: string, dimensiones = DIMENSIONES_EMBEDDING): number[] {
  const vector = new Array<number>(dimensiones).fill(0);
  const sumar = (rasgo: string, peso: number) => {
    const h = fnv1a(rasgo);
    vector[h % dimensiones] += (h & 0x80000000 ? -1 : 1) * peso;
  };
  for (const palabra of palabras(texto)) {
    sumar(`p:${palabra}`, 2);
    const conBordes = `_${palabra}_`;
    for (let i = 0; i + 3 <= conBordes.length; i++) sumar(`t:${conBordes.slice(i, i + 3)}`, 0.5);
  }
  const norma = Math.sqrt(vector.reduce((s, x) => s + x * x, 0));
  if (norma === 0) {
    vector[0] = 1; // texto vacío: vector unitario fijo (OpenSearch no acepta vectores nulos)
    return vector;
  }
  return vector.map((x) => x / norma);
}
