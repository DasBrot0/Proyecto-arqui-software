import { normalizarTexto } from '../../../dominio/busqueda-basica';
import {
  esVisible,
  type Categoria,
  type ProductoCatalogo,
  type ReglaModeracion,
} from '../../../dominio/catalogo';
import type { EventoDominio } from '../../../dominio/eventos';
import type {
  AlmacenArchivos,
  Cache,
  Carga,
  MovimientoStock,
  Transaccion,
  UnidadDeTrabajo,
} from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';

// Implementación en memoria de todos los puertos de persistencia del catálogo, para pruebas y para
// la demo sin base de datos. Simula la transacción: si fn falla, se restaura la copia previa.

interface Datos {
  productos: Map<string, ProductoCatalogo>;
  categorias: Map<string, Categoria>;
  movimientos: { pedidoId: string; productoId: string; cantidad: number; tipo: string }[];
  reglas: ReglaModeracion[];
  cargas: Map<string, Carga>;
  filas: Map<string, ProductoCatalogo[]>;
  outbox: EventoDominio[];
  procesados: Set<string>;
}

const copia = <T>(x: T): T => structuredClone(x);
const actualizadoEn = new Date('2026-10-01T12:00:00Z');
export const VENDEDOR_DEMO = '44444444-4444-4444-8444-444444444444';
export const CATEGORIA_DEMO = '55555555-5555-4555-8555-555555555555';

function productoDemo(p: Partial<ProductoCatalogo> & Pick<ProductoCatalogo, 'id'>) {
  return {
    vendedorId: VENDEDOR_DEMO,
    categoriaId: CATEGORIA_DEMO,
    titulo: 'Producto demo',
    descripcion: '',
    precio: 10,
    stock: 1,
    activo: true,
    ocultoPorSuspension: false,
    estadoModeracion: 'publicado' as const,
    atributos: {},
    unidadesVendidas: 0,
    version: 1,
    actualizadoEn,
    ...p,
  };
}

// Mismos productos que la demo de observabilidad (0.2.3) y que migraciones/002_datos_demo.sql
export const PRODUCTOS_DEMO: ProductoCatalogo[] = [
  productoDemo({
    id: '11111111-1111-4111-8111-111111111111',
    titulo: 'Chompa de alpaca',
    precio: 59.9,
    stock: 12,
    version: 3,
  }),
  productoDemo({
    id: '22222222-2222-4222-8222-222222222222',
    titulo: 'Cerámica de Chulucanas',
    precio: 120,
    stock: 0,
    version: 7,
  }),
  productoDemo({
    id: '33333333-3333-4333-8333-333333333333',
    titulo: 'Café de Villa Rica',
    precio: 15.5,
    stock: 40,
    activo: false,
  }),
];

export class AlmacenCatalogoMemoria implements UnidadDeTrabajo {
  private datos: Datos;

  constructor(
    productos: ProductoCatalogo[] = PRODUCTOS_DEMO,
    categorias: Categoria[] = [{ id: CATEGORIA_DEMO, nombre: 'Artesanía', padreId: null }],
    private readonly validador?: ValidadorEventos,
  ) {
    this.datos = {
      productos: new Map(copia(productos).map((p) => [p.id, p])),
      categorias: new Map(categorias.map((c) => [c.id, { ...c }])),
      movimientos: [],
      reglas: [],
      cargas: new Map(),
      filas: new Map(),
      outbox: [],
      procesados: new Set(),
    };
  }

  get outbox(): EventoDominio[] {
    return this.datos.outbox;
  }

  agregarRegla(regla: ReglaModeracion): void {
    this.datos.reglas.push(regla);
  }

  producto(id: string): ProductoCatalogo | undefined {
    return this.datos.productos.get(id);
  }

  async ejecutar<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T> {
    const respaldo = copia(this.datos);
    try {
      return await fn(this.transaccion());
    } catch (err) {
      this.datos = respaldo;
      throw err;
    }
  }

  async leer<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T> {
    return fn(this.transaccion());
  }

  private transaccion(): Transaccion {
    const d = () => this.datos;
    return {
      productos: {
        buscarPorIds: async (ids) =>
          copia([...d().productos.values()].filter((p) => ids.includes(p.id))),
        obtener: async (id) => copia(d().productos.get(id) ?? null),
        porVendedor: async (vendedorId) =>
          copia([...d().productos.values()].filter((p) => p.vendedorId === vendedorId)),
        listar: async (pagina, tamano) =>
          copia([...d().productos.values()].slice((pagina - 1) * tamano, pagina * tamano)),
        visiblesPorCategoria: async (categoriaId, pagina, tamano) =>
          copia(
            [...d().productos.values()]
              .filter((p) => p.categoriaId === categoriaId && esVisible(p))
              .sort((a, b) => b.actualizadoEn.getTime() - a.actualizadoEn.getTime())
              .slice((pagina - 1) * tamano, pagina * tamano),
          ),
        // Misma semántica que la consulta SQL de almacen-pg.ts (búsqueda básica de respaldo)
        buscarTexto: async (f) => {
          const coincide = (p: ProductoCatalogo) =>
            f.palabras.every((w) => normalizarTexto(`${p.titulo} ${p.descripcion}`).includes(w));
          const enTitulo = (p: ProductoCatalogo) =>
            f.palabras.every((w) => normalizarTexto(p.titulo).includes(w)) ? 1 : 0;
          const orden: Record<
            typeof f.orden,
            (a: ProductoCatalogo, b: ProductoCatalogo) => number
          > = {
            relevancia: (a, b) =>
              enTitulo(b) - enTitulo(a) || b.unidadesVendidas - a.unidadesVendidas,
            precio_asc: (a, b) => a.precio - b.precio,
            precio_desc: (a, b) => b.precio - a.precio,
            mas_vendidos: (a, b) => b.unidadesVendidas - a.unidadesVendidas,
          };
          const todos = [...d().productos.values()]
            .filter(
              (p) =>
                esVisible(p) &&
                coincide(p) &&
                (!f.categoriaId || p.categoriaId === f.categoriaId) &&
                (f.precioMin === undefined || p.precio >= f.precioMin) &&
                (f.precioMax === undefined || p.precio <= f.precioMax) &&
                (!f.soloConStock || p.stock > 0),
            )
            .sort((a, b) => orden[f.orden](a, b) || a.id.localeCompare(b.id));
          const inicio = (f.pagina - 1) * f.tamano;
          return { total: todos.length, productos: copia(todos.slice(inicio, inicio + f.tamano)) };
        },
        guardar: async (p) => void d().productos.set(p.id, copia(p)),
        descontarStock: async (id, cantidad) => {
          const p = d().productos.get(id);
          if (!p) return null;
          const descontado = Math.min(p.stock, cantidad);
          p.stock -= descontado;
          p.unidadesVendidas += descontado;
          p.version += 1;
          p.actualizadoEn = new Date();
          return { producto: copia(p), descontado };
        },
        reponerStock: async (id, cantidad) => {
          const p = d().productos.get(id);
          if (!p) return null;
          p.stock += cantidad;
          p.unidadesVendidas = Math.max(0, p.unidadesVendidas - cantidad);
          p.version += 1;
          p.actualizadoEn = new Date();
          return copia(p);
        },
        ocultarPorVendedor: async (vendedorId) => {
          const ocultos: ProductoCatalogo[] = [];
          for (const p of d().productos.values()) {
            if (p.vendedorId !== vendedorId || p.ocultoPorSuspension) continue;
            p.ocultoPorSuspension = true;
            p.version += 1;
            p.actualizadoEn = new Date();
            ocultos.push(copia(p));
          }
          return ocultos;
        },
      },
      categorias: {
        listar: async () => copia([...d().categorias.values()]),
        obtener: async (id) => copia(d().categorias.get(id) ?? null),
        guardar: async (c) => void d().categorias.set(c.id, { ...c }),
      },
      movimientos: {
        registrar: async (pedidoId, productoId, cantidad, tipo) =>
          void d().movimientos.push({ pedidoId, productoId, cantidad, tipo }),
        porReponer: async (pedidoId) => {
          const saldo = new Map<string, number>();
          for (const m of d().movimientos.filter((x) => x.pedidoId === pedidoId)) {
            const signo = m.tipo === 'DESCUENTO' ? 1 : -1;
            saldo.set(m.productoId, (saldo.get(m.productoId) ?? 0) + signo * m.cantidad);
          }
          return [...saldo.entries()]
            .filter(([, cantidad]) => cantidad > 0)
            .map(([productoId, cantidad]): MovimientoStock => ({ productoId, cantidad }));
        },
      },
      reglas: { activas: async () => copia(d().reglas) },
      cargas: {
        crear: async (c) => void d().cargas.set(c.id, copia(c)),
        obtener: async (id) => copia(d().cargas.get(id) ?? null),
        tomarPendiente: async () => {
          const c = [...d().cargas.values()].find((x) => x.estado === 'PENDIENTE');
          if (!c) return null;
          c.estado = 'PROCESANDO';
          return copia(c);
        },
        solicitarCancelacion: async (id) => {
          const c = d().cargas.get(id);
          if (c) c.cancelar = true;
        },
        actualizarProgreso: async (id, progreso) => {
          const c = d().cargas.get(id);
          if (c) Object.assign(c, copia(progreso));
        },
        guardarFilas: async (id, productos) =>
          void d().filas.set(id, [...(d().filas.get(id) ?? []), ...copia(productos)]),
        filasPreparadas: async (id) => copia(d().filas.get(id) ?? []),
        descartarFilas: async (id) => void d().filas.delete(id),
        finalizar: async (id, estado) => {
          const c = d().cargas.get(id);
          if (c) c.estado = estado;
        },
      },
      outbox: {
        agregar: async (evento) => {
          this.validador?.validar(evento);
          d().outbox.push(copia(evento));
        },
      },
      eventos: {
        registrar: async (eventId) => {
          if (d().procesados.has(eventId)) return false;
          d().procesados.add(eventId);
          return true;
        },
      },
    };
  }
}

export class CacheMemoria implements Cache {
  readonly valores = new Map<string, unknown>();
  aciertos = 0;

  async obtener<T>(clave: string): Promise<T | null> {
    if (!this.valores.has(clave)) return null;
    this.aciertos++;
    return copia(this.valores.get(clave) as T);
  }

  async guardar(clave: string, valor: unknown): Promise<void> {
    this.valores.set(clave, copia(valor));
  }

  async invalidar(...claves: string[]): Promise<void> {
    claves.forEach((c) => this.valores.delete(c));
  }
}

export class AlmacenArchivosMemoria implements AlmacenArchivos {
  readonly archivos = new Map<string, string>();

  async guardar(clave: string, contenido: string): Promise<void> {
    this.archivos.set(clave, contenido);
  }

  async leer(clave: string): Promise<string> {
    const contenido = this.archivos.get(clave);
    if (contenido === undefined) throw new Error(`Archivo no encontrado: ${clave}`);
    return contenido;
  }
}
