import { crearEvento, type EventoDominio } from '../eventos';
import type { Entidad, EstadoPedido, MaquinaEstados } from '../estados';
import type { Pedido } from '../pedido';
import { ESTADOS_DESPACHADOS } from '../pedido';
import { ConflictoError, NoEncontradoError } from '../errores';
import type { TransaccionPedidos, UnidadDeTrabajo } from '../puertos';

export const PRODUCTOR = 'svc-pedidos';

// Pasos de Pedidos en la saga coreografiada de compra (ADR-GLO-03, ADR-PED-02). Cada evento se
// procesa una sola vez (ADR-TAC-PED-07): el eventId se registra en `evento_procesado` en la
// misma transacción que la transición condicional, el historial y el outbox.
// ESC-PED-07 (Interoperabilidad) · DEC-16 (9.3, iteración 2): PagoConfirmado duplicado → 1 pedido.
export class SagaCompra {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly maquina: MaquinaEstados,
  ) {}

  private async transicionar(
    tx: TransaccionPedidos,
    entidad: Entidad,
    id: string,
    origen: EstadoPedido,
    destino: EstadoPedido,
    motivo: string,
  ): Promise<boolean> {
    if (!this.maquina.permite(entidad, origen, destino)) return false;
    return tx.pedidos.cambiarEstado(entidad, id, origen, destino, motivo);
  }

  private async pedidoDelEvento(tx: TransaccionPedidos, pedidoId: string): Promise<Pedido> {
    const pedido = await tx.pedidos.obtener(pedidoId);
    // Puede llegar antes de que se confirme el checkout: se reintenta y luego va a la DLQ
    if (!pedido) throw new NoEncontradoError(`Pedido ${pedidoId} no encontrado`);
    return pedido;
  }

  // RF-PED-06: confirma el pedido una sola vez y publica SubpedidoCreado por subpedido
  async alConfirmarPago(evento: EventoDominio): Promise<void> {
    const { pedidoId } = evento.datos as { pedidoId: string };
    await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return;
      const pedido = await this.pedidoDelEvento(tx, pedidoId);
      const cambio = await this.transicionar(
        tx,
        'pedido',
        pedido.id,
        pedido.estado,
        'pagado',
        'PagoConfirmado',
      );
      if (!cambio) return; // ya cancelado u otro estado: no se confirma dos veces
      for (const sp of pedido.subpedidos) {
        await this.transicionar(
          tx,
          'subpedido',
          sp.id,
          sp.estado,
          'en_preparacion',
          'PagoConfirmado',
        );
        await tx.outbox.agregar(
          crearEvento(
            'SubpedidoCreado',
            PRODUCTOR,
            {
              subpedidoId: sp.id,
              pedidoId: pedido.id,
              vendedorId: sp.vendedorId,
              compradorId: pedido.compradorId,
              direccionEntrega: pedido.direccionEntrega,
              items: sp.items.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad })),
            },
            evento.correlationId,
          ),
        );
      }
    });
  }

  // Pago rechazado: se cancela el pedido y se avisa con PedidoCancelado
  async alRechazarPago(evento: EventoDominio): Promise<void> {
    const { pedidoId, motivo } = evento.datos as { pedidoId: string; motivo: string };
    await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return;
      const pedido = await this.pedidoDelEvento(tx, pedidoId);
      await this.cancelarEnTx(
        tx,
        pedido,
        `pago_rechazado: ${motivo}`,
        evento.correlationId,
        'PagoRechazado',
      );
    });
  }

  async alConfirmarEntrega(evento: EventoDominio): Promise<void> {
    const { subpedidoId, pedidoId } = evento.datos as { subpedidoId: string; pedidoId: string };
    await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return;
      const pedido = await this.pedidoDelEvento(tx, pedidoId);
      const sp = pedido.subpedidos.find((x) => x.id === subpedidoId);
      if (!sp) throw new NoEncontradoError(`Subpedido ${subpedidoId} no encontrado`);
      if (
        await this.transicionar(tx, 'subpedido', sp.id, sp.estado, 'entregado', 'EntregaConfirmada')
      ) {
        sp.estado = 'entregado';
      }
      const terminados = pedido.subpedidos.every((x) =>
        ['entregado', 'cancelado', 'reembolsado'].includes(x.estado),
      );
      if (terminados) {
        await this.transicionar(
          tx,
          'pedido',
          pedido.id,
          pedido.estado,
          'entregado',
          'EntregaConfirmada',
        );
      }
    });
  }

  // Compensación de Pagos (ReembolsoEmitido): el subpedido queda reembolsado
  async alEmitirReembolso(evento: EventoDominio): Promise<void> {
    const { subpedidoId, pedidoId } = evento.datos as { subpedidoId: string; pedidoId: string };
    await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return;
      const pedido = await this.pedidoDelEvento(tx, pedidoId);
      const sp = pedido.subpedidos.find((x) => x.id === subpedidoId);
      if (!sp) throw new NoEncontradoError(`Subpedido ${subpedidoId} no encontrado`);
      if (
        await this.transicionar(
          tx,
          'subpedido',
          sp.id,
          sp.estado,
          'reembolsado',
          'ReembolsoEmitido',
        )
      ) {
        sp.estado = 'reembolsado';
      }
      if (pedido.subpedidos.every((x) => x.estado === 'reembolsado')) {
        await this.transicionar(
          tx,
          'pedido',
          pedido.id,
          pedido.estado,
          'reembolsado',
          'ReembolsoEmitido',
        );
      }
    });
  }

  // Disputas coreografiadas (8.2): DisputaAbierta deja el subpedido en `en_disputa`
  async alAbrirDisputa(evento: EventoDominio): Promise<void> {
    const { subpedidoId } = evento.datos as { subpedidoId: string };
    await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return;
      const sp = await this.subpedidoDelEvento(tx, subpedidoId);
      await this.transicionar(tx, 'subpedido', sp.id, sp.estado, 'en_disputa', 'DisputaAbierta');
    });
  }

  // A favor del vendedor el subpedido vuelve a `entregado`; a favor del comprador o parcial se
  // queda en `en_disputa` hasta que Pagos publique ReembolsoEmitido (pasa a `reembolsado`).
  async alResolverDisputa(evento: EventoDominio): Promise<void> {
    const { subpedidoId, resolucion } = evento.datos as {
      subpedidoId: string;
      resolucion: 'a_favor_comprador' | 'a_favor_vendedor' | 'parcial';
    };
    await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return;
      if (resolucion !== 'a_favor_vendedor') return;
      const sp = await this.subpedidoDelEvento(tx, subpedidoId);
      await this.transicionar(tx, 'subpedido', sp.id, sp.estado, 'entregado', 'DisputaResuelta');
    });
  }

  private async subpedidoDelEvento(tx: TransaccionPedidos, subpedidoId: string) {
    const sp = await tx.pedidos.obtenerSubpedido(subpedidoId);
    if (!sp) throw new NoEncontradoError(`Subpedido ${subpedidoId} no encontrado`);
    return sp;
  }

  // RF-PED-10: el comprador cancela antes de que algún subpedido se despache
  async cancelarPorComprador(compradorId: string, pedidoId: string): Promise<void> {
    await this.uow.ejecutar(async (tx) => {
      const pedido = await tx.pedidos.obtener(pedidoId);
      if (!pedido || pedido.compradorId !== compradorId) {
        throw new NoEncontradoError('Pedido no encontrado');
      }
      if (pedido.subpedidos.some((sp) => ESTADOS_DESPACHADOS.includes(sp.estado))) {
        throw new ConflictoError('El pedido ya fue despachado y no se puede cancelar');
      }
      if (!this.maquina.permite('pedido', pedido.estado, 'cancelado')) {
        throw new ConflictoError(`No se puede cancelar un pedido en estado ${pedido.estado}`);
      }
      await this.cancelarEnTx(
        tx,
        pedido,
        'cancelado_por_comprador',
        `PED-${pedido.id}`,
        'Cancelacion',
      );
    });
  }

  private async cancelarEnTx(
    tx: TransaccionPedidos,
    pedido: Pedido,
    motivo: string,
    correlationId: string,
    origenEvento: string,
  ): Promise<void> {
    const cambio = await this.transicionar(
      tx,
      'pedido',
      pedido.id,
      pedido.estado,
      'cancelado',
      origenEvento,
    );
    if (!cambio) return;
    for (const sp of pedido.subpedidos) {
      await this.transicionar(tx, 'subpedido', sp.id, sp.estado, 'cancelado', origenEvento);
    }
    // Pagos reembolsa (si cobró), Catálogo repone stock y Logística anula la guía
    await tx.outbox.agregar(
      crearEvento(
        'PedidoCancelado',
        PRODUCTOR,
        { pedidoId: pedido.id, motivo, canceladoEn: new Date().toISOString() },
        correlationId,
      ),
    );
  }

  // RF-PED-09: el vendedor marca su subpedido como listo y lo entrega al courier
  async marcarListo(vendedorId: string, subpedidoId: string): Promise<void> {
    await this.uow.ejecutar(async (tx) => {
      const sp = await tx.pedidos.obtenerSubpedido(subpedidoId);
      if (!sp || sp.vendedorId !== vendedorId)
        throw new NoEncontradoError('Subpedido no encontrado');
      this.maquina.validar('subpedido', sp.estado, 'enviado');
      await tx.pedidos.cambiarEstado('subpedido', sp.id, sp.estado, 'enviado', 'ListoDespacho');
    });
  }
}
