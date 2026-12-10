import { aCentimos, aSoles } from '../dinero';
import { ConflictoError, SolicitudInvalidaError } from '../errores';
import type {
  CatalogoPreciosStock,
  CotizadorEnvios,
  ItemCarrito,
  RepositorioCarrito,
} from '../puertos';

export const MAXIMO_ITEMS_CARRITO = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validarProductoId(productoId: string): void {
  if (!UUID.test(productoId)) throw new SolicitudInvalidaError('productoId inválido');
}

export function validarCantidad(cantidad: unknown): number {
  if (
    typeof cantidad !== 'number' ||
    !Number.isInteger(cantidad) ||
    cantidad < 1 ||
    cantidad > 99
  ) {
    throw new SolicitudInvalidaError('cantidad debe ser un entero entre 1 y 99');
  }
  return cantidad;
}

export interface GrupoVendedor {
  vendedorId: string;
  subtotal: string;
  envio?: string;
  items: (ItemCarrito & { precio: string; estado: string })[];
}

export class CasosUsoCarrito {
  constructor(
    private readonly carritos: RepositorioCarrito,
    private readonly catalogo: CatalogoPreciosStock,
    private readonly cotizador?: CotizadorEnvios,
    private readonly distritoOrigen = 'Lima',
  ) {}

  async poner(compradorId: string, productoId: string, cantidad: unknown): Promise<void> {
    validarProductoId(productoId);
    const c = validarCantidad(cantidad);
    const actuales = await this.carritos.obtener(compradorId);
    const yaEsta = actuales.some((i) => i.productoId === productoId);
    if (!yaEsta && actuales.length >= MAXIMO_ITEMS_CARRITO) {
      throw new SolicitudInvalidaError(
        `El carrito admite como máximo ${MAXIMO_ITEMS_CARRITO} productos`,
      );
    }
    await this.carritos.poner(compradorId, productoId, c);
  }

  quitar(compradorId: string, productoId: string): Promise<void> {
    validarProductoId(productoId);
    return this.carritos.quitar(compradorId, productoId);
  }

  vaciar(compradorId: string): Promise<void> {
    return this.carritos.vaciar(compradorId);
  }

  async deshacer(compradorId: string, productoId: string): Promise<void> {
    validarProductoId(productoId);
    if (!(await this.carritos.deshacer(compradorId, productoId))) {
      throw new ConflictoError('El plazo para deshacer terminó o el producto ya fue modificado');
    }
  }

  // Muestra el carrito con el precio vigente del catálogo, agrupado por vendedor.
  async ver(
    compradorId: string,
    distritoDestino?: string,
  ): Promise<{ grupos: GrupoVendedor[]; items: ItemCarrito[] }> {
    const items = await this.carritos.obtener(compradorId);
    if (items.length === 0) return { grupos: [], items };
    const precios = await this.catalogo.consultar(items.map((i) => i.productoId));
    const grupos = new Map<string, GrupoVendedor>();
    for (const item of items) {
      const p = precios.find((x) => x.productoId === item.productoId);
      if (!p) continue;
      const vendedorId = p.vendedorId ?? 'desconocido';
      const grupo = grupos.get(vendedorId) ?? { vendedorId, subtotal: '0.00', items: [] };
      grupo.items.push({ ...item, precio: p.precio, estado: p.estado });
      grupo.subtotal = aSoles(aCentimos(grupo.subtotal) + aCentimos(p.precio) * item.cantidad);
      grupos.set(vendedorId, grupo);
    }
    const cotizador = this.cotizador;
    if (distritoDestino && cotizador) {
      await Promise.all(
        [...grupos.values()].map(async (grupo) => {
          const cotizacion = await cotizador.cotizar(
            this.distritoOrigen,
            distritoDestino,
            grupo.items.map(({ productoId, cantidad }) => ({ productoId, cantidad })),
          );
          grupo.envio = aSoles(cotizacion.costoCentimos);
        }),
      );
    }
    return { grupos: [...grupos.values()], items };
  }
}
