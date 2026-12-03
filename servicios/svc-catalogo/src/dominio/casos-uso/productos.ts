import { randomUUID } from 'node:crypto';
import { estadoPublico, moderar, type Categoria, type ProductoCatalogo } from '../catalogo';
import { NoEncontradoError, SolicitudInvalidaError } from '../errores';
import { crearEvento, type Outbox } from '../eventos';
import type { Cache, Sanitizador, UnidadDeTrabajo } from '../puertos';
import { CACHE_CATEGORIAS, claveFicha } from './consultas';

export const PRODUCTOR = 'svc-catalogo';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DatosProducto {
  titulo?: unknown;
  descripcion?: unknown;
  precio?: unknown;
  stock?: unknown;
  categoriaId?: unknown;
  atributos?: unknown;
  activo?: unknown;
}

// Evento interno del módulo (ADR-CAT-02): lo consume svc-busqueda para actualizar el índice.
export async function registrarProductoActualizado(
  outbox: Outbox,
  producto: ProductoCatalogo,
  correlationId: string,
): Promise<void> {
  await outbox.agregar(
    crearEvento(
      'ProductoActualizado',
      PRODUCTOR,
      {
        productoId: producto.id,
        vendedorId: producto.vendedorId,
        version: producto.version,
        estado: estadoPublico(producto),
      },
      correlationId,
    ),
  );
}

export function validarUuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) {
    throw new SolicitudInvalidaError(`${campo} debe ser un UUID`);
  }
  return valor;
}

// Reglas de los campos editables; se reutilizan en la carga masiva.
export function validarCampos(datos: DatosProducto, parcial: boolean) {
  const r: Partial<
    Pick<
      ProductoCatalogo,
      'titulo' | 'descripcion' | 'precio' | 'stock' | 'categoriaId' | 'atributos' | 'activo'
    >
  > = {};
  if (datos.titulo !== undefined || !parcial) {
    if (typeof datos.titulo !== 'string' || datos.titulo.trim().length < 3) {
      throw new SolicitudInvalidaError('titulo debe tener al menos 3 caracteres');
    }
    if (datos.titulo.length > 150) throw new SolicitudInvalidaError('titulo supera 150 caracteres');
    r.titulo = datos.titulo.trim();
  }
  if (datos.descripcion !== undefined) {
    if (typeof datos.descripcion !== 'string') {
      throw new SolicitudInvalidaError('descripcion debe ser texto');
    }
    r.descripcion = datos.descripcion;
  }
  if (datos.precio !== undefined || !parcial) {
    const precio = Number(datos.precio);
    if (!Number.isFinite(precio) || precio <= 0 || Math.round(precio * 100) !== precio * 100) {
      throw new SolicitudInvalidaError('precio debe ser mayor que 0 y con hasta 2 decimales');
    }
    r.precio = precio;
  }
  if (datos.stock !== undefined || !parcial) {
    const stock = Number(datos.stock);
    if (!Number.isInteger(stock) || stock < 0) {
      throw new SolicitudInvalidaError('stock debe ser un entero mayor o igual a 0');
    }
    r.stock = stock;
  }
  if (datos.categoriaId !== undefined && datos.categoriaId !== null) {
    r.categoriaId = validarUuid(datos.categoriaId, 'categoriaId');
  }
  if (datos.atributos !== undefined) {
    if (typeof datos.atributos !== 'object' || datos.atributos === null) {
      throw new SolicitudInvalidaError('atributos debe ser un objeto');
    }
    r.atributos = datos.atributos as Record<string, unknown>;
  }
  if (datos.activo !== undefined) {
    if (typeof datos.activo !== 'boolean') throw new SolicitudInvalidaError('activo es booleano');
    r.activo = datos.activo;
  }
  return r;
}

export class ComandosProductos {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly cache: Cache,
    private readonly sanitizador: Sanitizador,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async publicar(
    vendedorId: string,
    datos: DatosProducto,
    correlationId?: string,
  ): Promise<ProductoCatalogo> {
    const campos = validarCampos(datos, false);
    return this.uow.ejecutar(async (tx) => {
      if (campos.categoriaId && !(await tx.categorias.obtener(campos.categoriaId))) {
        throw new SolicitudInvalidaError('La categoría no existe');
      }
      const descripcion = this.sanitizador.limpiar(campos.descripcion ?? '');
      const producto: ProductoCatalogo = {
        id: randomUUID(),
        vendedorId,
        categoriaId: campos.categoriaId ?? null,
        titulo: campos.titulo!,
        descripcion,
        precio: campos.precio!,
        stock: campos.stock!,
        activo: campos.activo ?? true,
        ocultoPorSuspension: false,
        estadoModeracion: moderar(`${campos.titulo} ${descripcion}`, await tx.reglas.activas()),
        atributos: campos.atributos ?? {},
        unidadesVendidas: 0,
        version: 1,
        actualizadoEn: this.reloj(),
      };
      await tx.productos.guardar(producto);
      await registrarProductoActualizado(tx.outbox, producto, correlationId ?? producto.id);
      return producto;
    });
  }

  // Edición (RF-CAT-02): en el mismo punto donde se escribe el outbox se invalida la ficha en caché.
  async actualizar(
    vendedorId: string,
    productoId: string,
    datos: DatosProducto,
    correlationId?: string,
  ): Promise<ProductoCatalogo> {
    const campos = validarCampos(datos, true);
    const producto = await this.uow.ejecutar(async (tx) => {
      const actual = await tx.productos.obtener(productoId);
      // Un producto ajeno responde igual que uno inexistente (no revela que existe)
      if (!actual || actual.vendedorId !== vendedorId) {
        throw new NoEncontradoError('Producto no encontrado');
      }
      if (campos.categoriaId && !(await tx.categorias.obtener(campos.categoriaId))) {
        throw new SolicitudInvalidaError('La categoría no existe');
      }
      const nuevo: ProductoCatalogo = { ...actual, ...campos };
      if (campos.descripcion !== undefined) {
        nuevo.descripcion = this.sanitizador.limpiar(campos.descripcion);
      }
      if (campos.titulo !== undefined || campos.descripcion !== undefined) {
        nuevo.estadoModeracion = moderar(
          `${nuevo.titulo} ${nuevo.descripcion}`,
          await tx.reglas.activas(),
        );
      }
      nuevo.version = actual.version + 1;
      nuevo.actualizadoEn = this.reloj();
      await tx.productos.guardar(nuevo);
      await registrarProductoActualizado(tx.outbox, nuevo, correlationId ?? productoId);
      return nuevo;
    });
    // Cache-Aside (ESC-CAT-03, DEC-45): borra la ficha después del commit del outbox.
    await this.cache.invalidar(claveFicha(productoId));
    return producto;
  }

  // Configurar categorías (RF-CAT-08): invalida el árbol en caché.
  async guardarCategoria(datos: {
    id?: unknown;
    nombre?: unknown;
    padreId?: unknown;
  }): Promise<Categoria> {
    if (typeof datos.nombre !== 'string' || datos.nombre.trim().length < 2) {
      throw new SolicitudInvalidaError('nombre debe tener al menos 2 caracteres');
    }
    const categoria: Categoria = {
      id: datos.id === undefined ? randomUUID() : validarUuid(datos.id, 'id'),
      nombre: datos.nombre.trim(),
      padreId:
        datos.padreId === undefined || datos.padreId === null
          ? null
          : validarUuid(datos.padreId, 'padreId'),
    };
    if (categoria.padreId === categoria.id) {
      throw new SolicitudInvalidaError('Una categoría no puede ser su propia padre');
    }
    await this.uow.ejecutar(async (tx) => {
      if (categoria.padreId && !(await tx.categorias.obtener(categoria.padreId))) {
        throw new SolicitudInvalidaError('La categoría padre no existe');
      }
      await tx.categorias.guardar(categoria);
    });
    await this.cache.invalidar(CACHE_CATEGORIAS);
    return categoria;
  }
}
