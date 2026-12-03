import { determinarEstado, type EstadoProducto, type Producto } from './precio-stock';

// Entidades del catálogo (ADR-CAT-04): parte fija del producto + atributos variables por categoría.

export type EstadoModeracion = 'publicado' | 'en_revision';

export interface ProductoCatalogo {
  id: string;
  vendedorId: string;
  categoriaId: string | null;
  titulo: string;
  descripcion: string;
  precio: number;
  stock: number;
  activo: boolean; // el vendedor lo puede pausar
  ocultoPorSuspension: boolean; // VendedorSuspendido (RF-CAT-12)
  estadoModeracion: EstadoModeracion;
  atributos: Record<string, unknown>;
  unidadesVendidas: number;
  version: number;
  actualizadoEn: Date;
}

export interface Categoria {
  id: string;
  nombre: string;
  padreId: string | null;
}

export interface NodoCategoria extends Categoria {
  hijas: NodoCategoria[];
}

export interface FichaProducto {
  productoId: string;
  vendedorId: string;
  categoriaId: string | null;
  titulo: string;
  descripcion: string;
  precio: string;
  moneda: 'PEN';
  estado: EstadoProducto;
  atributos: Record<string, unknown>;
  unidadesVendidas: number;
  version: number;
  actualizadoEn: string;
}

// Solo se muestra (y se vende) lo activo, moderado y de un vendedor no suspendido.
export function esVisible(
  p: Pick<ProductoCatalogo, 'activo' | 'ocultoPorSuspension' | 'estadoModeracion'>,
): boolean {
  return p.activo && !p.ocultoPorSuspension && p.estadoModeracion === 'publicado';
}

export function estadoPublico(p: ProductoCatalogo): EstadoProducto {
  return determinarEstado({ activo: esVisible(p), stock: p.stock });
}

// Vista que usa la API de precio y stock (contratos/apis/precios-stock.v1.yaml).
export function aPrecioStock(p: ProductoCatalogo): Producto {
  return {
    id: p.id,
    vendedorId: p.vendedorId,
    precio: p.precio,
    stock: p.stock,
    activo: esVisible(p),
    version: p.version,
    actualizadoEn: p.actualizadoEn,
  };
}

export function aFicha(p: ProductoCatalogo): FichaProducto {
  return {
    productoId: p.id,
    vendedorId: p.vendedorId,
    categoriaId: p.categoriaId,
    titulo: p.titulo,
    descripcion: p.descripcion,
    precio: p.precio.toFixed(2),
    moneda: 'PEN',
    estado: estadoPublico(p),
    atributos: p.atributos,
    unidadesVendidas: p.unidadesVendidas,
    version: p.version,
    actualizadoEn: p.actualizadoEn.toISOString(),
  };
}

export function construirArbol(categorias: Categoria[]): NodoCategoria[] {
  const nodos = new Map<string, NodoCategoria>(
    categorias.map((c) => [c.id, { ...c, hijas: [] as NodoCategoria[] }]),
  );
  const raices: NodoCategoria[] = [];
  for (const nodo of nodos.values()) {
    const padre = nodo.padreId ? nodos.get(nodo.padreId) : undefined;
    if (padre) padre.hijas.push(nodo);
    else raices.push(nodo);
  }
  const ordenar = (lista: NodoCategoria[]) => {
    lista.sort((a, b) => a.nombre.localeCompare(b.nombre));
    lista.forEach((n) => ordenar(n.hijas));
  };
  ordenar(raices);
  return raices;
}

export interface ReglaModeracion {
  tipo: 'termino' | 'expresion';
  valor: string;
}

const normalizar = (texto: string) => texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Moderación (ADR-TAC-CAT-05): si el texto coincide con una regla activa, queda en revisión.
export function moderar(texto: string, reglas: ReglaModeracion[]): EstadoModeracion {
  const limpio = normalizar(texto);
  for (const regla of reglas) {
    if (regla.tipo === 'termino' && limpio.includes(normalizar(regla.valor))) return 'en_revision';
    if (regla.tipo === 'expresion') {
      try {
        if (new RegExp(regla.valor, 'i').test(limpio)) return 'en_revision';
      } catch {
        // Una expresión mal escrita no debe bloquear la publicación
      }
    }
  }
  return 'publicado';
}
