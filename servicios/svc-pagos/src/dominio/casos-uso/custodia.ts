import { aCentimos } from '../dinero';
import type { EventoDominio } from '../eventos';
import type { Retencion } from '../modelo';
import type { Transaccion, UnidadDeTrabajo } from '../puertos';
import { registrarCompensacion } from './compensaciones';

// Datos de los eventos que consume Pagos (contratos/eventos)
export interface DatosEntregaConfirmada {
  subpedidoId: string;
  pedidoId: string;
  vendedorId: string;
  entregadoEn: string;
}
export interface DatosDisputaAbierta {
  disputaId: string;
  subpedidoId: string;
  vendedorId: string;
  motivo: string;
  abiertaEn: string;
}
export interface DatosDisputaResuelta {
  disputaId: string;
  subpedidoId: string;
  vendedorId: string;
  resolucion: 'a_favor_comprador' | 'a_favor_vendedor' | 'parcial';
  montoReembolso?: string;
}
export interface DatosPedidoCancelado {
  pedidoId: string;
  motivo: string;
  canceladoEn: string;
}

const DIA_MS = 24 * 60 * 60 * 1000;

// Custodia y reembolsos (6.3): reacciona a los eventos de la saga coreografiada. Cada evento se
// procesa una sola vez: el eventId se registra en `evento_procesado` en la misma transacción
// que el cambio de la retención y el registro de la compensación (ADR-TAC-PAG-10, ESC-PAG-10).
export class CustodiaReembolsos {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly diasPeriodoReclamo = 7,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  private async unaVez(
    evento: Pick<EventoDominio, 'eventId' | 'tipo'>,
    fn: (tx: Transaccion, ahora: Date) => Promise<void>,
  ): Promise<boolean> {
    return this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return false;
      await fn(tx, this.reloj());
      return true;
    });
  }

  // EntregaConfirmada inicia el periodo de reclamo del subpedido (RF-PAG-04)
  entregaConfirmada(evento: EventoDominio<DatosEntregaConfirmada>): Promise<boolean> {
    return this.unaVez(evento, async (tx, ahora) => {
      const r = await tx.retenciones.porSubpedido(evento.datos.subpedidoId);
      if (!r || r.reclamoHasta || !['RETENIDA', 'EN_DISPUTA'].includes(r.estado)) return;
      const entregadoEn = new Date(evento.datos.entregadoEn);
      r.entregadoEn = entregadoEn;
      r.reclamoHasta = new Date(entregadoEn.getTime() + this.diasPeriodoReclamo * DIA_MS);
      r.actualizadoEn = ahora;
      await tx.retenciones.actualizar(r);
    });
  }

  // Choreography: DisputaAbierta suspende la liberación hasta que llegue DisputaResuelta
  disputaAbierta(evento: EventoDominio<DatosDisputaAbierta>): Promise<boolean> {
    return this.unaVez(evento, async (tx, ahora) => {
      const r = await tx.retenciones.porSubpedido(evento.datos.subpedidoId);
      if (!r || r.estado !== 'RETENIDA') return;
      r.estado = 'EN_DISPUTA';
      r.disputaId = evento.datos.disputaId;
      r.actualizadoEn = ahora;
      await tx.retenciones.actualizar(r);
    });
  }

  // DisputaResuelta decide si se libera o se reembolsa (total o parcial)
  disputaResuelta(evento: EventoDominio<DatosDisputaResuelta>): Promise<boolean> {
    return this.unaVez(evento, async (tx, ahora) => {
      const r = await tx.retenciones.porSubpedido(evento.datos.subpedidoId);
      if (!r || !['RETENIDA', 'EN_DISPUTA', 'LIBERADA'].includes(r.estado)) return;
      const { resolucion, montoReembolso } = evento.datos;
      const restante = r.montoCentimos - r.montoReembolsadoCentimos;
      const monto =
        resolucion === 'a_favor_comprador'
          ? restante
          : resolucion === 'parcial' && montoReembolso
            ? aCentimos(montoReembolso)
            : 0;
      if (monto > 0) {
        const motivo =
          resolucion === 'parcial' && monto < restante
            ? 'disputa_parcial'
            : 'disputa_a_favor_comprador';
        await registrarCompensacion(tx, r, monto, motivo, evento.correlationId, ahora);
      } else {
        await reanudar(tx, r, ahora);
      }
    });
  }

  // PedidoCancelado: si el pago no se confirmó solo se cancela; si ya se cobró, se compensa
  pedidoCancelado(evento: EventoDominio<DatosPedidoCancelado>): Promise<boolean> {
    return this.unaVez(evento, async (tx, ahora) => {
      for (const r of await tx.retenciones.porPedido(evento.datos.pedidoId)) {
        if (r.estado === 'PENDIENTE_PAGO') {
          r.estado = 'CANCELADA';
          r.actualizadoEn = ahora;
          await tx.retenciones.actualizar(r);
        } else if (['RETENIDA', 'EN_DISPUTA', 'LIBERADA'].includes(r.estado)) {
          await registrarCompensacion(
            tx,
            r,
            r.montoCentimos - r.montoReembolsadoCentimos,
            'pedido_cancelado',
            evento.correlationId,
            ahora,
          );
        }
      }
      const cobros = new Set(
        (await tx.retenciones.porPedido(evento.datos.pedidoId)).map((r) => r.cobroId),
      );
      for (const cobroId of cobros) {
        const cobro = await tx.cobros.buscarPorId(cobroId);
        if (cobro?.estado === 'pendiente') {
          cobro.estado = 'cancelado';
          cobro.actualizadoEn = ahora;
          await tx.cobros.actualizar(cobro);
        }
      }
    });
  }
}

async function reanudar(tx: Transaccion, r: Retencion, ahora: Date): Promise<void> {
  if (r.estado !== 'EN_DISPUTA') return;
  r.estado = 'RETENIDA';
  r.actualizadoEn = ahora;
  await tx.retenciones.actualizar(r);
}
