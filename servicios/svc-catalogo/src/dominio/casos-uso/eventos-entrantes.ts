import type { EventoDominio } from '../eventos';
import type { Cache, UnidadDeTrabajo } from '../puertos';
import { claveFicha } from './consultas';
import { registrarProductoActualizado } from './productos';

export interface DatosPagoConfirmado {
  pedidoId: string;
  items?: { productoId: string; cantidad: number }[];
}

export interface DatosPedidoCancelado {
  pedidoId: string;
}

export interface DatosVendedorSuspendido {
  vendedorId: string;
}

// Consumidores de eventos de otros módulos. Cada uno registra el eventId en evento_procesado en la
// misma transacción que el cambio y el outbox: un duplicado no tiene efecto. Después del commit se
// invalida la ficha en caché de cada producto afectado (Cache-Aside).
export class ReaccionesCatalogo {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly cache: Cache,
    private readonly alSobrevender: (productoId: string, faltante: number) => void = () => {},
  ) {}

  // RF-CAT-11: descuenta el stock al confirmarse el pago, sin dejarlo negativo.
  async pagoConfirmado(evento: EventoDominio<DatosPagoConfirmado>): Promise<string[]> {
    const { pedidoId, items = [] } = evento.datos;
    const afectados = await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return [];
      const ids: string[] = [];
      for (const item of items) {
        const resultado = await tx.productos.descontarStock(item.productoId, item.cantidad);
        if (!resultado) continue;
        if (resultado.descontado < item.cantidad) {
          this.alSobrevender(item.productoId, item.cantidad - resultado.descontado);
        }
        if (resultado.descontado > 0) {
          await tx.movimientos.registrar(
            pedidoId,
            item.productoId,
            resultado.descontado,
            'DESCUENTO',
          );
        }
        await registrarProductoActualizado(tx.outbox, resultado.producto, evento.correlationId);
        ids.push(item.productoId);
      }
      return ids;
    });
    await this.invalidar(afectados);
    return afectados;
  }

  // Compensación propia de Catálogo: repone exactamente lo descontado para ese pedido.
  async pedidoCancelado(evento: EventoDominio<DatosPedidoCancelado>): Promise<string[]> {
    const { pedidoId } = evento.datos;
    const afectados = await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return [];
      const ids: string[] = [];
      for (const mov of await tx.movimientos.porReponer(pedidoId)) {
        const producto = await tx.productos.reponerStock(mov.productoId, mov.cantidad);
        if (!producto) continue;
        await tx.movimientos.registrar(pedidoId, mov.productoId, mov.cantidad, 'REPOSICION');
        await registrarProductoActualizado(tx.outbox, producto, evento.correlationId);
        ids.push(mov.productoId);
      }
      return ids;
    });
    await this.invalidar(afectados);
    return afectados;
  }

  // RF-CAT-12 / ESC-CAT-08 (interoperabilidad, ADR-TAC-CAT-08: Adaptar la interfaz): oculta todos
  // los productos del vendedor en una transacción.
  async vendedorSuspendido(evento: EventoDominio<DatosVendedorSuspendido>): Promise<string[]> {
    const afectados = await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return [];
      const ocultos = await tx.productos.ocultarPorVendedor(evento.datos.vendedorId);
      for (const producto of ocultos) {
        await registrarProductoActualizado(tx.outbox, producto, evento.correlationId);
      }
      return ocultos.map((p) => p.id);
    });
    await this.invalidar(afectados);
    return afectados;
  }

  private async invalidar(ids: string[]): Promise<void> {
    if (ids.length > 0) await this.cache.invalidar(...ids.map(claveFicha));
  }
}
