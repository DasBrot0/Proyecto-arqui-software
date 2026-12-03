// Patrón cloud Compensating Transaction (8.5; DEC-46, iteración 7 de 9.5): deshace el cobro de un
// subpedido ya pagado con un reembolso idempotente (`reembolso:<subpedidoId>`), registrado en la
// tabla `compensaciones` (PENDIENTE → EJECUTADA | FALLIDA). Un evento duplicado no crea una segunda
// compensación (ESC-PAG-10, ADR-TAC-PAG-10; también ESC-VEN-07).
import { randomUUID } from 'node:crypto';
import { aMonto, calcularComision, MONEDA } from '../dinero';
import { crearEvento } from '../eventos';
import {
  CUENTA_COMISIONES,
  CUENTA_CUSTODIA,
  CUENTA_REEMBOLSOS,
  crearAsiento,
  cuentaVendedor,
} from '../libro-mayor';
import type { Compensacion, MotivoCompensacion, Retencion } from '../modelo';
import type { PasarelaPagos, Transaccion, UnidadDeTrabajo } from '../puertos';
import { log } from '../../observabilidad/log';
import { PRODUCTOR } from './cobros';

export const MAX_INTENTOS_COMPENSACION = 5;

export function claveReembolso(subpedidoId: string): string {
  return `reembolso:${subpedidoId}`;
}

// Paso 1 de la transacción compensatoria: se registra PENDIENTE en la misma transacción en que se
// consume el evento que la origina (PedidoCancelado o DisputaResuelta). La clave idempotente
// `reembolso:<subpedidoId>` es única: un evento repetido no crea una segunda compensación.
export async function registrarCompensacion(
  tx: Transaccion,
  retencion: Retencion,
  montoCentimos: number,
  motivo: MotivoCompensacion,
  correlationId: string,
  ahora: Date,
): Promise<boolean> {
  const restante = retencion.montoCentimos - retencion.montoReembolsadoCentimos;
  const monto = Math.min(montoCentimos, restante);
  if (monto <= 0) return false;
  const total = monto === restante;
  const compensacion: Compensacion = {
    id: randomUUID(),
    retencionId: retencion.id,
    cobroId: retencion.cobroId,
    pedidoId: retencion.pedidoId,
    subpedidoId: retencion.subpedidoId,
    vendedorId: retencion.vendedorId,
    motivo,
    montoCentimos: monto,
    total,
    // Si el dinero ya pasó al saldo del vendedor, el reembolso se descuenta de ese saldo y se
    // refleja como ajuste negativo en la siguiente liquidación
    ajusteLiquidacion: retencion.estado === 'LIBERADA',
    idempotencyKey: claveReembolso(retencion.subpedidoId),
    estado: 'PENDIENTE',
    intentos: 0,
    ultimoError: null,
    reembolsoPasarelaId: null,
    correlationId,
    creadoEn: ahora,
    ejecutadaEn: null,
  };
  if (!(await tx.compensaciones.registrar(compensacion))) return false;
  // Se reserva el monto para que la liberación no lo entregue al vendedor mientras se reembolsa
  retencion.montoReembolsadoCentimos += monto;
  if (total && retencion.estado !== 'LIBERADA') retencion.estado = 'EN_COMPENSACION';
  else if (retencion.estado === 'EN_DISPUTA') retencion.estado = 'RETENIDA';
  retencion.actualizadoEn = ahora;
  await tx.retenciones.actualizar(retencion);
  return true;
}

export interface ResultadoCompensaciones {
  ejecutadas: number;
  fallidas: number;
}

// Paso 2: ejecuta las compensaciones PENDIENTE (con intentos restantes):
// reembolso en la pasarela con la clave idempotente, anulación de la retención en el libro mayor
// (o ajuste negativo al vendedor si ya se había liberado) y evento ReembolsoEmitido por outbox.
// Ejecutarla dos veces nunca reembolsa dos veces: la pasarela deduplica por clave y la transición
// a EJECUTADA es condicional.
export class EjecutorCompensaciones {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly pasarela: PasarelaPagos,
    private readonly maxIntentos = MAX_INTENTOS_COMPENSACION,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async ejecutarPendientes(): Promise<ResultadoCompensaciones> {
    const lista = await this.uow.ejecutar((tx) =>
      tx.compensaciones.ejecutables(this.maxIntentos, 50),
    );
    const resultado = { ejecutadas: 0, fallidas: 0 };
    for (const c of lista) {
      if (await this.ejecutar(c)) resultado.ejecutadas++;
      else resultado.fallidas++;
    }
    return resultado;
  }

  async ejecutar(compensacion: Compensacion): Promise<boolean> {
    let reembolsoId: string;
    try {
      const cobro = await this.uow.ejecutar((tx) => tx.cobros.buscarPorId(compensacion.cobroId));
      if (!cobro?.referenciaPasarela)
        throw new Error('El cobro no tiene referencia en la pasarela');
      ({ reembolsoId } = await this.pasarela.reembolsar({
        idempotencyKey: compensacion.idempotencyKey,
        referencia: cobro.referenciaPasarela,
        montoCentimos: compensacion.montoCentimos,
      }));
    } catch (err) {
      await this.registrarFallo(compensacion.id, err);
      return false;
    }

    await this.uow.ejecutar(async (tx) => {
      const ahora = this.reloj();
      if (!(await tx.compensaciones.marcarEjecutada(compensacion.id, reembolsoId, ahora))) return;
      const retencion = await tx.retenciones.porId(compensacion.retencionId);
      if (!retencion) throw new Error(`Retención ${compensacion.retencionId} no encontrada`);
      await tx.libro.registrar(asientoDeReembolso(compensacion, retencion, ahora));
      if (compensacion.total) {
        retencion.estado = 'REEMBOLSADA';
        retencion.actualizadoEn = ahora;
        await tx.retenciones.actualizar(retencion);
      }
      await tx.outbox.agregar(
        crearEvento(
          'ReembolsoEmitido',
          PRODUCTOR,
          {
            reembolsoId: compensacion.id,
            pedidoId: compensacion.pedidoId,
            subpedidoId: compensacion.subpedidoId,
            monto: aMonto(compensacion.montoCentimos),
            moneda: MONEDA,
            motivo: compensacion.motivo,
            ajusteLiquidacion: compensacion.ajusteLiquidacion,
            emitidoEn: ahora.toISOString(),
          },
          compensacion.correlationId,
          ahora,
        ),
      );
    });
    return true;
  }

  private async registrarFallo(id: string, err: unknown): Promise<void> {
    await this.uow.ejecutar(async (tx) => {
      const actual = await tx.compensaciones.porId(id);
      if (!actual || actual.estado === 'EJECUTADA') return;
      actual.intentos += 1;
      // Sigue PENDIENTE mientras queden intentos (misma clave idempotente); al agotarlos queda
      // FALLIDA para revisión manual (la alarma se dispara con el log y la métrica de FALLIDA).
      actual.estado = actual.intentos >= this.maxIntentos ? 'FALLIDA' : 'PENDIENTE';
      actual.ultimoError = err instanceof Error ? err.message : String(err);
      await tx.compensaciones.actualizar(actual);
      if (actual.estado === 'FALLIDA') {
        log('error', 'Compensación FALLIDA tras agotar los reintentos: requiere revisión manual', {
          compensacionId: actual.id,
          idempotencyKey: actual.idempotencyKey,
          intentos: actual.intentos,
        });
      }
    });
  }
}

export function asientoDeReembolso(c: Compensacion, r: Retencion, ahora: Date) {
  if (!c.ajusteLiquidacion) {
    // Anula la retención: el dinero sale de custodia hacia el comprador
    return crearAsiento(
      'REEMBOLSO',
      c.id,
      [
        { cuenta: CUENTA_CUSTODIA, montoCentimos: -c.montoCentimos },
        { cuenta: CUENTA_REEMBOLSOS, montoCentimos: c.montoCentimos },
      ],
      ahora,
    );
  }
  // Ya liberado: se descuenta del saldo del vendedor (ajuste negativo para la próxima liquidación)
  // y Qhatu devuelve la parte proporcional de su comisión
  const comision = calcularComision(c.montoCentimos, r.tasaComision);
  return crearAsiento(
    'AJUSTE_REEMBOLSO',
    c.id,
    [
      { cuenta: cuentaVendedor(c.vendedorId), montoCentimos: -(c.montoCentimos - comision) },
      { cuenta: CUENTA_COMISIONES, montoCentimos: -comision },
      { cuenta: CUENTA_REEMBOLSOS, montoCentimos: c.montoCentimos },
    ],
    ahora,
  );
}
