import type { EventoDominio } from '../../../dominio/eventos';
import type { Entidad, EstadoPedido, Transicion } from '../../../dominio/estados';
import { TRANSICIONES_POR_DEFECTO } from '../../../dominio/estados';
import type { Pedido, Subpedido } from '../../../dominio/pedido';
import type {
  ItemCarrito,
  RepositorioCarrito,
  RepositorioPedidos,
  TransaccionPedidos,
  UnidadDeTrabajo,
} from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';

export interface RegistroHistorial {
  entidad: Entidad;
  id: string;
  origen: EstadoPedido;
  destino: EstadoPedido;
  motivo: string;
}

// Repositorio y unidad de trabajo en memoria (pruebas y desarrollo sin Docker). Simula la
// transacción: si el caso de uso falla, se restaura el estado anterior (rollback).
export class AlmacenPedidosMemoria implements RepositorioPedidos, UnidadDeTrabajo {
  pedidos = new Map<string, Pedido>();
  historial: RegistroHistorial[] = [];
  outbox: EventoDominio[] = [];
  procesados = new Set<string>();

  constructor(private readonly validador?: ValidadorEventos) {}

  async ejecutar<T>(fn: (tx: TransaccionPedidos) => Promise<T>): Promise<T> {
    const respaldo = structuredClone({
      pedidos: this.pedidos,
      historial: this.historial,
      outbox: this.outbox,
      procesados: this.procesados,
    });
    try {
      return await fn({
        pedidos: this,
        outbox: {
          agregar: async (evento) => {
            this.validador?.validar(evento);
            this.outbox.push(evento);
          },
        },
        eventos: {
          registrar: async (eventId) => {
            if (this.procesados.has(eventId)) return false;
            this.procesados.add(eventId);
            return true;
          },
        },
      });
    } catch (err) {
      Object.assign(this, respaldo);
      throw err;
    }
  }

  eventosDeTipo(tipo: string): EventoDominio[] {
    return this.outbox.filter((e) => e.tipo === tipo);
  }

  async crear(pedido: Pedido): Promise<void> {
    this.pedidos.set(pedido.id, structuredClone(pedido));
  }

  async obtener(id: string): Promise<Pedido | null> {
    const p = this.pedidos.get(id);
    return p ? structuredClone(p) : null;
  }

  async obtenerPorClave(compradorId: string, clave: string): Promise<Pedido | null> {
    const p = [...this.pedidos.values()].find(
      (x) => x.compradorId === compradorId && x.idempotencyKey === clave,
    );
    return p ? structuredClone(p) : null;
  }

  async listarPorComprador(compradorId: string): Promise<Pedido[]> {
    return [...this.pedidos.values()]
      .filter((p) => p.compradorId === compradorId)
      .map((p) => structuredClone(p));
  }

  async listarSubpedidosDeVendedor(vendedorId: string): Promise<Subpedido[]> {
    return [...this.pedidos.values()]
      .flatMap((p) => p.subpedidos)
      .filter((sp) => sp.vendedorId === vendedorId)
      .map((sp) => structuredClone(sp));
  }

  async obtenerSubpedido(id: string): Promise<Subpedido | null> {
    for (const p of this.pedidos.values()) {
      const sp = p.subpedidos.find((x) => x.id === id);
      if (sp) return structuredClone(sp);
    }
    return null;
  }

  async asignarCobro(pedidoId: string, cobroId: string): Promise<void> {
    const p = this.pedidos.get(pedidoId);
    if (p) p.cobroId = cobroId;
  }

  async cambiarEstado(
    entidad: Entidad,
    id: string,
    origen: EstadoPedido,
    destino: EstadoPedido,
    motivo: string,
  ): Promise<boolean> {
    let objetivo: { estado: EstadoPedido } | undefined;
    for (const p of this.pedidos.values()) {
      if (entidad === 'pedido' && p.id === id) objetivo = p;
      if (entidad === 'subpedido') objetivo ??= p.subpedidos.find((sp) => sp.id === id);
    }
    if (!objetivo || objetivo.estado !== origen) return false;
    objetivo.estado = destino;
    this.historial.push({ entidad, id, origen, destino, motivo });
    return true;
  }

  async transiciones(): Promise<Transicion[]> {
    return TRANSICIONES_POR_DEFECTO;
  }
}

export class CarritoMemoria implements RepositorioCarrito {
  private readonly borrados = new Map<string, { cantidad: number; vence: number }>();
  private readonly carritos = new Map<string, Map<string, number>>();

  async obtener(compradorId: string): Promise<ItemCarrito[]> {
    const c = this.carritos.get(compradorId) ?? new Map<string, number>();
    return [...c.entries()].map(([productoId, cantidad]) => ({ productoId, cantidad }));
  }

  async poner(compradorId: string, productoId: string, cantidad: number): Promise<void> {
    const c = this.carritos.get(compradorId) ?? new Map<string, number>();
    this.borrados.delete(compradorId + productoId);
    c.set(productoId, cantidad);
    this.carritos.set(compradorId, c);
  }

  async quitar(compradorId: string, productoId: string): Promise<void> {
    const cantidad = this.carritos.get(compradorId)?.get(productoId);
    if (cantidad !== undefined)
      this.borrados.set(compradorId + productoId, { cantidad, vence: Date.now() + 10000 });
    this.carritos.get(compradorId)?.delete(productoId);
  }

  async deshacer(compradorId: string, productoId: string): Promise<boolean> {
    const copia = this.borrados.get(compradorId + productoId);
    if (!copia || copia.vence <= Date.now()) return false;
    if (this.carritos.get(compradorId)?.has(productoId)) return false;
    await this.poner(compradorId, productoId, copia.cantidad);
    return true;
  }

  async vaciar(compradorId: string): Promise<void> {
    this.carritos.delete(compradorId);
  }
}
