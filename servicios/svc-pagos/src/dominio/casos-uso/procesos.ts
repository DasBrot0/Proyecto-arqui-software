import { randomUUID } from 'node:crypto';
import { calcularComision } from '../dinero';
import {
  CUENTA_COMISIONES,
  CUENTA_CUSTODIA,
  CUENTA_TRANSFERENCIAS,
  crearAsiento,
  cuentaVendedor,
} from '../libro-mayor';
import type {
  Cobro,
  Conciliacion,
  DetalleLiquidacion,
  Diferencia,
  Liquidacion,
  Retencion,
} from '../modelo';
import type {
  PasarelaPagos,
  ProveedorFacturacion,
  ResultadoReporte,
  SaldoVendedor,
  UnidadDeTrabajo,
} from '../puertos';

// Casos de uso de pagos-procesos (tareas programadas con EventBridge Scheduler, ADR-PAG-04).

export function esLiberable(r: Retencion, ahora: Date): boolean {
  return (
    r.estado === 'RETENIDA' &&
    r.reclamoHasta !== null &&
    r.reclamoHasta.getTime() <= ahora.getTime()
  );
}

// Liberación (cada hora): subpedidos cuyo periodo de reclamo venció sin disputa abierta pasan al
// saldo del vendedor descontando la comisión (RF-PAG-04, RF-PAG-05). Lo reservado para reembolsos
// parciales no se libera.
export class LiberarFondos {
  constructor(private readonly uow: UnidadDeTrabajo) {}

  async ejecutar(
    ahora: Date = new Date(),
  ): Promise<{ liberadas: number; comisionCentimos: number }> {
    const candidatas = await this.uow.ejecutar((tx) => tx.retenciones.liberables(ahora, 500));
    const resultado = { liberadas: 0, comisionCentimos: 0 };
    for (const candidata of candidatas) {
      await this.uow.ejecutar(async (tx) => {
        const r = await tx.retenciones.porId(candidata.id);
        if (!r || !esLiberable(r, ahora)) return; // cambió desde la consulta (p. ej. disputa)
        const neto = r.montoCentimos - r.montoReembolsadoCentimos;
        const comision = calcularComision(neto, r.tasaComision);
        r.estado = 'LIBERADA';
        r.comisionCentimos = comision;
        r.liberadaEn = ahora;
        r.actualizadoEn = ahora;
        await tx.retenciones.actualizar(r);
        if (neto > 0) {
          await tx.libro.registrar(
            crearAsiento(
              'LIBERACION',
              r.id,
              [
                { cuenta: CUENTA_CUSTODIA, montoCentimos: -neto },
                { cuenta: cuentaVendedor(r.vendedorId), montoCentimos: neto - comision },
                { cuenta: CUENTA_COMISIONES, montoCentimos: comision },
              ],
              ahora,
            ),
          );
        }
        if (comision > 0) {
          // Comprobante electrónico de la comisión (lo emite el proceso de facturación)
          await tx.comprobantes.crear({
            id: randomUUID(),
            retencionId: r.id,
            vendedorId: r.vendedorId,
            montoComisionCentimos: comision,
            estado: 'PENDIENTE',
            intentos: 0,
            numero: null,
            ultimoError: null,
            creadoEn: ahora,
          });
        }
        resultado.liberadas++;
        resultado.comisionCentimos += comision;
      });
    }
    return resultado;
  }
}

// Liquidación semanal (ESC-PAG-04, ADR-TAC-PAG-04: cada lote en su propia transacción): genera una orden de transferencia por vendedor con saldo
// positivo, en lotes de 500. Un saldo negativo (ajuste por un reembolso posterior a la liberación)
// no se transfiere y se compensa con lo que se libere después.
export class LiquidarVendedores {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly tamanoLote = 500,
  ) {}

  async ejecutar(
    ahora: Date = new Date(),
  ): Promise<{ liquidacion: Liquidacion; saldosNegativos: number }> {
    const liquidacion: Liquidacion = {
      id: randomUUID(),
      creadoEn: ahora,
      estado: 'ABIERTA',
      totalCentimos: 0,
      vendedores: 0,
      detalles: [],
    };
    await this.uow.ejecutar((tx) => tx.liquidaciones.crear(liquidacion));
    let despuesDe: string | null = null;
    let saldosNegativos = 0;
    for (;;) {
      const cursor: string | null = despuesDe;
      const saldos: SaldoVendedor[] = await this.uow.ejecutar((tx) =>
        tx.libro.vendedoresConSaldo(this.tamanoLote, cursor),
      );
      if (saldos.length === 0) break;
      despuesDe = saldos[saldos.length - 1].vendedorId;
      const lote: DetalleLiquidacion[] = [];
      await this.uow.ejecutar(async (tx) => {
        for (const s of saldos) {
          if (s.saldoCentimos <= 0) {
            saldosNegativos++;
            continue;
          }
          await tx.libro.registrar(
            crearAsiento(
              'LIQUIDACION',
              liquidacion.id,
              [
                { cuenta: cuentaVendedor(s.vendedorId), montoCentimos: -s.saldoCentimos },
                { cuenta: CUENTA_TRANSFERENCIAS, montoCentimos: s.saldoCentimos },
              ],
              ahora,
            ),
          );
          await tx.retenciones.marcarLiquidadas(s.vendedorId, liquidacion.id);
          lote.push({ vendedorId: s.vendedorId, montoCentimos: s.saldoCentimos });
        }
        if (lote.length > 0) await tx.liquidaciones.agregarDetalles(liquidacion.id, lote);
      });
      liquidacion.detalles.push(...lote);
      if (saldos.length < this.tamanoLote) break;
    }
    liquidacion.totalCentimos = liquidacion.detalles.reduce((t, d) => t + d.montoCentimos, 0);
    liquidacion.vendedores = liquidacion.detalles.length;
    liquidacion.estado = 'CERRADA';
    await this.uow.ejecutar((tx) =>
      tx.liquidaciones.cerrar(liquidacion.id, liquidacion.totalCentimos, liquidacion.vendedores),
    );
    return { liquidacion, saldosNegativos };
  }
}

// Compara los cobros confirmados de Qhatu con el reporte de la pasarela (ESC-PAG-09).
export function compararConReporte(cobros: Cobro[], reporte: ResultadoReporte[]): Diferencia[] {
  const diferencias: Diferencia[] = [];
  const aprobados = new Map(
    reporte.filter((r) => r.estado === 'aprobado').map((r) => [r.referencia, r]),
  );
  for (const c of cobros) {
    const ref = c.referenciaPasarela ?? '';
    const enPasarela = aprobados.get(ref);
    if (!enPasarela) {
      diferencias.push({
        tipo: 'FALTA_EN_PASARELA',
        referencia: ref,
        cobroId: c.id,
        montoQhatuCentimos: c.montoCentimos,
        montoPasarelaCentimos: null,
      });
    } else if (enPasarela.montoCentimos !== c.montoCentimos) {
      diferencias.push({
        tipo: 'MONTO_DISTINTO',
        referencia: ref,
        cobroId: c.id,
        montoQhatuCentimos: c.montoCentimos,
        montoPasarelaCentimos: enPasarela.montoCentimos,
      });
    }
    aprobados.delete(ref);
  }
  for (const r of aprobados.values()) {
    diferencias.push({
      tipo: 'FALTA_EN_QHATU',
      referencia: r.referencia,
      cobroId: null,
      montoQhatuCentimos: null,
      montoPasarelaCentimos: r.montoCentimos,
    });
  }
  return diferencias;
}

// Conciliación diaria (03:00): importa el reporte del día anterior por el puerto de la pasarela,
// lo convierte al modelo del libro mayor y registra las diferencias.
export class ConciliarTransacciones {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly pasarela: PasarelaPagos,
  ) {}

  async ejecutar(dia: Date, ahora: Date = new Date()): Promise<Conciliacion> {
    const desde = new Date(Date.UTC(dia.getUTCFullYear(), dia.getUTCMonth(), dia.getUTCDate()));
    const hasta = new Date(desde.getTime() + 24 * 60 * 60 * 1000);
    const reporte = await this.pasarela.obtenerReporte(desde, hasta);
    return this.uow.ejecutar(async (tx) => {
      const cobros = await tx.cobros.confirmadosEntre(desde, hasta);
      const conciliacion: Conciliacion = {
        id: randomUUID(),
        fecha: desde.toISOString().slice(0, 10),
        cobrosRevisados: cobros.length,
        diferencias: compararConReporte(cobros, reporte),
        creadoEn: ahora,
      };
      await tx.conciliaciones.guardar(conciliacion);
      return conciliacion;
    });
  }
}

// Facturación: emite el comprobante de cada comisión con el proveedor OSE/PSE y reintenta los
// que fallaron hasta un máximo de intentos (RES-04, ADR-PAG-06).
export class EmitirComprobantes {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly proveedor: ProveedorFacturacion,
    private readonly maxIntentos = 5,
  ) {}

  async ejecutar(): Promise<{ emitidos: number; fallidos: number }> {
    const pendientes = await this.uow.ejecutar((tx) =>
      tx.comprobantes.pendientes(this.maxIntentos, 100),
    );
    const resultado = { emitidos: 0, fallidos: 0 };
    for (const c of pendientes) {
      try {
        const { numero } = await this.proveedor.emitir({
          comprobanteId: c.id,
          vendedorId: c.vendedorId,
          montoCentimos: c.montoComisionCentimos,
          concepto: 'Comisión por venta en Qhatu',
        });
        c.estado = 'EMITIDO';
        c.numero = numero;
        c.ultimoError = null;
        resultado.emitidos++;
      } catch (err) {
        c.estado = 'FALLIDO';
        c.ultimoError = err instanceof Error ? err.message : String(err);
        resultado.fallidos++;
      }
      c.intentos += 1;
      await this.uow.ejecutar((tx) => tx.comprobantes.actualizar(c));
    }
    return resultado;
  }
}
