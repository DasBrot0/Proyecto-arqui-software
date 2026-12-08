import type { Pool, PoolClient } from 'pg';
import type {
  Cobro,
  Compensacion,
  Comprobante,
  EstadoCompensacion,
  Retencion,
  WebhookRechazado,
} from '../../../dominio/modelo';
import type { Transaccion, UnidadDeTrabajo } from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';
import { OutboxPg, RegistroEventosProcesadosPg } from './outbox-pg';
import { enTransaccion } from './pool';

// Repositorios de la base `pagos` sobre `pg`. Todas las consultas usan parámetros ($1, $2...).
// Las lecturas de una fila que luego se modifica usan FOR UPDATE: siempre corren dentro de la
// transacción de la unidad de trabajo.

type Fila = Record<string, unknown>;
const num = (v: unknown): number => Number(v);
const fecha = (v: unknown): Date | null =>
  v === null || v === undefined ? null : new Date(v as string);

function aCobro(f: Fila): Cobro {
  return {
    id: f.id as string,
    pedidoId: f.pedido_id as string,
    compradorId: (f.comprador_id as string) ?? null,
    idempotencyKey: f.idempotency_key as string,
    huella: f.huella as string,
    montoCentimos: num(f.monto_centimos),
    estado: f.estado as Cobro['estado'],
    referenciaPasarela: (f.referencia_pasarela as string) ?? null,
    urlPago: (f.url_pago as string) ?? null,
    motivoRechazo: (f.motivo_rechazo as string) ?? null,
    creadoEn: fecha(f.creado_en) as Date,
    actualizadoEn: fecha(f.actualizado_en) as Date,
    confirmadoEn: fecha(f.confirmado_en),
    revisionManualDesde: fecha(f.revision_manual_desde),
    cargosEnviados: num(f.cargos_enviados ?? 0),
    consultasEstado: num(f.consultas_estado ?? 0),
    sinRespuestaEn: fecha(f.sin_respuesta_en),
  };
}

function aWebhookRechazado(f: Fila): WebhookRechazado {
  return {
    id: num(f.id),
    motivo: f.motivo as WebhookRechazado['motivo'],
    origen: (f.origen as string) ?? null,
    referenciaDeclarada: (f.referencia_declarada as string) ?? null,
    recibidoEn: fecha(f.recibido_en) as Date,
  };
}

function aRetencion(f: Fila): Retencion {
  return {
    id: f.id as string,
    cobroId: f.cobro_id as string,
    pedidoId: f.pedido_id as string,
    subpedidoId: f.subpedido_id as string,
    vendedorId: f.vendedor_id as string,
    montoCentimos: num(f.monto_centimos),
    montoReembolsadoCentimos: num(f.monto_reembolsado_centimos),
    tasaComision: num(f.tasa_comision),
    comisionCentimos: num(f.comision_centimos),
    items: f.items as Retencion['items'],
    estado: f.estado as Retencion['estado'],
    entregadoEn: fecha(f.entregado_en),
    reclamoHasta: fecha(f.reclamo_hasta),
    disputaId: (f.disputa_id as string) ?? null,
    liberadaEn: fecha(f.liberada_en),
    liquidacionId: (f.liquidacion_id as string) ?? null,
    actualizadoEn: fecha(f.actualizado_en) as Date,
  };
}

function aCompensacion(f: Fila): Compensacion {
  return {
    id: f.id as string,
    retencionId: f.retencion_id as string,
    cobroId: f.cobro_id as string,
    pedidoId: f.pedido_id as string,
    subpedidoId: f.subpedido_id as string,
    vendedorId: f.vendedor_id as string,
    motivo: f.motivo as Compensacion['motivo'],
    montoCentimos: num(f.monto_centimos),
    total: f.total as boolean,
    ajusteLiquidacion: f.ajuste_liquidacion as boolean,
    idempotencyKey: f.idempotency_key as string,
    estado: f.estado as EstadoCompensacion,
    intentos: num(f.intentos),
    ultimoError: (f.ultimo_error as string) ?? null,
    reembolsoPasarelaId: (f.reembolso_pasarela_id as string) ?? null,
    correlationId: f.correlation_id as string,
    creadoEn: fecha(f.creado_en) as Date,
    ejecutadaEn: fecha(f.ejecutada_en),
  };
}

function aComprobante(f: Fila): Comprobante {
  return {
    id: f.id as string,
    retencionId: f.retencion_id as string,
    vendedorId: f.vendedor_id as string,
    montoComisionCentimos: num(f.monto_comision_centimos),
    estado: f.estado as Comprobante['estado'],
    intentos: num(f.intentos),
    numero: (f.numero as string) ?? null,
    ultimoError: (f.ultimo_error as string) ?? null,
    creadoEn: fecha(f.creado_en) as Date,
  };
}

export function crearTransaccionPg(c: PoolClient, validador?: ValidadorEventos): Transaccion {
  const una = async <T>(sql: string, params: unknown[], mapa: (f: Fila) => T) => {
    const { rows } = await c.query(sql, params);
    return rows[0] ? mapa(rows[0]) : null;
  };
  const varias = async <T>(sql: string, params: unknown[], mapa: (f: Fila) => T) =>
    (await c.query(sql, params)).rows.map(mapa);

  return {
    cobros: {
      buscarPorClave: (clave) =>
        una('SELECT * FROM cobros WHERE idempotency_key = $1', [clave], aCobro),
      buscarPorId: (id) => una('SELECT * FROM cobros WHERE id = $1 FOR UPDATE', [id], aCobro),
      buscarPorReferencia: (ref) =>
        una('SELECT * FROM cobros WHERE referencia_pasarela = $1', [ref], aCobro),
      crear: async (k) => {
        await c.query(
          `INSERT INTO cobros (id, pedido_id, comprador_id, idempotency_key, huella, monto_centimos,
             estado, referencia_pasarela, url_pago, motivo_rechazo, creado_en, actualizado_en, confirmado_en)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            k.id,
            k.pedidoId,
            k.compradorId,
            k.idempotencyKey,
            k.huella,
            k.montoCentimos,
            k.estado,
            k.referenciaPasarela,
            k.urlPago,
            k.motivoRechazo,
            k.creadoEn,
            k.actualizadoEn,
            k.confirmadoEn,
          ],
        );
      },
      actualizar: async (k) => {
        await c.query(
          `UPDATE cobros SET estado = $2, referencia_pasarela = $3, url_pago = $4, motivo_rechazo = $5,
             actualizado_en = $6, confirmado_en = $7, revision_manual_desde = $8 WHERE id = $1`,
          [
            k.id,
            k.estado,
            k.referenciaPasarela,
            k.urlPago,
            k.motivoRechazo,
            k.actualizadoEn,
            k.confirmadoEn,
            k.revisionManualDesde,
          ],
        );
      },
      pendientes: (antesDe, limite) =>
        varias(
          `SELECT * FROM cobros WHERE estado = 'pendiente' AND creado_en <= $1
              AND revision_manual_desde IS NULL
            ORDER BY creado_en LIMIT $2`,
          [antesDe, limite],
          aCobro,
        ),
      confirmadosEntre: (desde, hasta) =>
        varias(
          `SELECT * FROM cobros WHERE confirmado_en >= $1 AND confirmado_en < $2`,
          [desde, hasta],
          aCobro,
        ),
      buscarPorPedido: (pedidoId) =>
        una(
          'SELECT * FROM cobros WHERE pedido_id = $1 ORDER BY creado_en DESC LIMIT 1',
          [pedidoId],
          aCobro,
        ),
      recientes: (limite) =>
        varias('SELECT * FROM cobros ORDER BY creado_en DESC LIMIT $1', [limite], aCobro),
      sumarCargoEnviado: async (id) => {
        await c.query('UPDATE cobros SET cargos_enviados = cargos_enviados + 1 WHERE id = $1', [
          id,
        ]);
      },
      sumarConsultaEstado: async (id) => {
        await c.query('UPDATE cobros SET consultas_estado = consultas_estado + 1 WHERE id = $1', [
          id,
        ]);
      },
      marcarSinRespuesta: async (id, ahora) => {
        await c.query(
          'UPDATE cobros SET sin_respuesta_en = COALESCE(sin_respuesta_en, $2) WHERE id = $1',
          [id, ahora],
        );
      },
    },
    webhooksRechazados: {
      registrar: async (w) => {
        await c.query(
          `INSERT INTO webhooks_rechazados (motivo, origen, referencia_declarada, recibido_en)
           VALUES ($1, $2, $3, $4)`,
          [w.motivo, w.origen, w.referenciaDeclarada, w.recibidoEn],
        );
      },
      recientes: (limite) =>
        varias(
          'SELECT * FROM webhooks_rechazados ORDER BY recibido_en DESC, id DESC LIMIT $1',
          [limite],
          aWebhookRechazado,
        ),
      totalesPorMotivo: async () => {
        const { rows } = await c.query(
          'SELECT motivo, count(*) AS total FROM webhooks_rechazados GROUP BY motivo',
        );
        const totales = { firma_invalida: 0, fuera_de_ventana: 0 };
        for (const f of rows) totales[f.motivo as keyof typeof totales] = num(f.total);
        return totales;
      },
    },
    retenciones: {
      crear: async (r) => {
        await c.query(
          `INSERT INTO retenciones (id, cobro_id, pedido_id, subpedido_id, vendedor_id, monto_centimos,
             monto_reembolsado_centimos, tasa_comision, comision_centimos, items, estado, entregado_en,
             reclamo_hasta, disputa_id, liberada_en, liquidacion_id, actualizado_en)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [
            r.id,
            r.cobroId,
            r.pedidoId,
            r.subpedidoId,
            r.vendedorId,
            r.montoCentimos,
            r.montoReembolsadoCentimos,
            r.tasaComision,
            r.comisionCentimos,
            JSON.stringify(r.items),
            r.estado,
            r.entregadoEn,
            r.reclamoHasta,
            r.disputaId,
            r.liberadaEn,
            r.liquidacionId,
            r.actualizadoEn,
          ],
        );
      },
      porId: (id) => una('SELECT * FROM retenciones WHERE id = $1 FOR UPDATE', [id], aRetencion),
      porSubpedido: (id) =>
        una('SELECT * FROM retenciones WHERE subpedido_id = $1 FOR UPDATE', [id], aRetencion),
      porPedido: (id) =>
        varias(
          'SELECT * FROM retenciones WHERE pedido_id = $1 ORDER BY subpedido_id FOR UPDATE',
          [id],
          aRetencion,
        ),
      porCobro: (id) =>
        varias(
          'SELECT * FROM retenciones WHERE cobro_id = $1 ORDER BY subpedido_id FOR UPDATE',
          [id],
          aRetencion,
        ),
      actualizar: async (r) => {
        await c.query(
          `UPDATE retenciones SET monto_reembolsado_centimos = $2, comision_centimos = $3, estado = $4,
             entregado_en = $5, reclamo_hasta = $6, disputa_id = $7, liberada_en = $8,
             liquidacion_id = $9, actualizado_en = $10 WHERE id = $1`,
          [
            r.id,
            r.montoReembolsadoCentimos,
            r.comisionCentimos,
            r.estado,
            r.entregadoEn,
            r.reclamoHasta,
            r.disputaId,
            r.liberadaEn,
            r.liquidacionId,
            r.actualizadoEn,
          ],
        );
      },
      liberables: (ahora, limite) =>
        varias(
          `SELECT * FROM retenciones WHERE estado = 'RETENIDA' AND reclamo_hasta <= $1
            ORDER BY reclamo_hasta LIMIT $2`,
          [ahora, limite],
          aRetencion,
        ),
      marcarLiquidadas: async (vendedorId, liquidacionId) => {
        await c.query(
          `UPDATE retenciones SET liquidacion_id = $2
            WHERE vendedor_id = $1 AND estado = 'LIBERADA' AND liquidacion_id IS NULL`,
          [vendedorId, liquidacionId],
        );
      },
    },
    libro: {
      registrar: async (a) => {
        await c.query(
          'INSERT INTO asientos (id, tipo, referencia, creado_en) VALUES ($1, $2, $3, $4)',
          [a.id, a.tipo, a.referencia, a.creadoEn],
        );
        for (const m of a.movimientos) {
          await c.query(
            'INSERT INTO movimientos (asiento_id, cuenta, monto_centimos) VALUES ($1, $2, $3)',
            [a.id, m.cuenta, m.montoCentimos],
          );
        }
      },
      saldo: async (cuenta) => {
        const { rows } = await c.query(
          'SELECT COALESCE(SUM(monto_centimos), 0) AS saldo FROM movimientos WHERE cuenta = $1',
          [cuenta],
        );
        return num(rows[0].saldo);
      },
      vendedoresConSaldo: (limite, despuesDe) =>
        varias(
          `SELECT substr(cuenta, 10) AS vendedor_id, SUM(monto_centimos) AS saldo
             FROM movimientos
            WHERE cuenta LIKE 'vendedor:%' AND ($2::text IS NULL OR cuenta > 'vendedor:' || $2)
            GROUP BY cuenta HAVING SUM(monto_centimos) <> 0
            ORDER BY cuenta LIMIT $1`,
          [limite, despuesDe],
          (f) => ({ vendedorId: f.vendedor_id as string, saldoCentimos: num(f.saldo) }),
        ),
    },
    compensaciones: {
      registrar: async (k) => {
        const { rowCount } = await c.query(
          `INSERT INTO compensaciones (id, retencion_id, cobro_id, pedido_id, subpedido_id, vendedor_id,
             motivo, monto_centimos, total, ajuste_liquidacion, idempotency_key, estado, intentos,
             ultimo_error, reembolso_pasarela_id, correlation_id, creado_en, ejecutada_en)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            k.id,
            k.retencionId,
            k.cobroId,
            k.pedidoId,
            k.subpedidoId,
            k.vendedorId,
            k.motivo,
            k.montoCentimos,
            k.total,
            k.ajusteLiquidacion,
            k.idempotencyKey,
            k.estado,
            k.intentos,
            k.ultimoError,
            k.reembolsoPasarelaId,
            k.correlationId,
            k.creadoEn,
            k.ejecutadaEn,
          ],
        );
        return rowCount === 1;
      },
      porId: (id) =>
        una('SELECT * FROM compensaciones WHERE id = $1 FOR UPDATE', [id], aCompensacion),
      ejecutables: (max, limite) =>
        varias(
          `SELECT * FROM compensaciones WHERE estado = 'PENDIENTE' AND intentos < $1
            ORDER BY creado_en LIMIT $2`,
          [max, limite],
          aCompensacion,
        ),
      listar: (estado) =>
        varias(
          `SELECT * FROM compensaciones WHERE ($1::text IS NULL OR estado = $1)
            ORDER BY creado_en DESC LIMIT 200`,
          [estado ?? null],
          aCompensacion,
        ),
      actualizar: async (k) => {
        await c.query(
          `UPDATE compensaciones SET estado = $2, intentos = $3, ultimo_error = $4 WHERE id = $1`,
          [k.id, k.estado, k.intentos, k.ultimoError],
        );
      },
      marcarEjecutada: async (id, reembolsoId, ahora) => {
        const { rowCount } = await c.query(
          `UPDATE compensaciones SET estado = 'EJECUTADA', reembolso_pasarela_id = $2, ejecutada_en = $3
            WHERE id = $1 AND estado <> 'EJECUTADA'`,
          [id, reembolsoId, ahora],
        );
        return rowCount === 1;
      },
    },
    liquidaciones: {
      crear: async (l) => {
        await c.query(
          'INSERT INTO liquidaciones (id, estado, total_centimos, vendedores, creado_en) VALUES ($1, $2, $3, $4, $5)',
          [l.id, l.estado, l.totalCentimos, l.vendedores, l.creadoEn],
        );
      },
      agregarDetalles: async (id, detalles) => {
        for (const d of detalles) {
          await c.query(
            'INSERT INTO liquidacion_detalle (liquidacion_id, vendedor_id, monto_centimos) VALUES ($1, $2, $3)',
            [id, d.vendedorId, d.montoCentimos],
          );
        }
      },
      cerrar: async (id, total, vendedores) => {
        await c.query(
          `UPDATE liquidaciones SET estado = 'CERRADA', total_centimos = $2, vendedores = $3 WHERE id = $1`,
          [id, total, vendedores],
        );
      },
    },
    comprobantes: {
      crear: async (k) => {
        await c.query(
          `INSERT INTO comprobantes (id, retencion_id, vendedor_id, monto_comision_centimos, estado,
             intentos, numero, ultimo_error, creado_en)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (retencion_id) DO NOTHING`,
          [
            k.id,
            k.retencionId,
            k.vendedorId,
            k.montoComisionCentimos,
            k.estado,
            k.intentos,
            k.numero,
            k.ultimoError,
            k.creadoEn,
          ],
        );
      },
      pendientes: (max, limite) =>
        varias(
          `SELECT * FROM comprobantes WHERE estado <> 'EMITIDO' AND intentos < $1
            ORDER BY creado_en LIMIT $2`,
          [max, limite],
          aComprobante,
        ),
      actualizar: async (k) => {
        await c.query(
          'UPDATE comprobantes SET estado = $2, intentos = $3, numero = $4, ultimo_error = $5 WHERE id = $1',
          [k.id, k.estado, k.intentos, k.numero, k.ultimoError],
        );
      },
    },
    conciliaciones: {
      guardar: async (k) => {
        await c.query(
          'INSERT INTO conciliaciones (id, fecha, cobros_revisados, creado_en) VALUES ($1, $2, $3, $4)',
          [k.id, k.fecha, k.cobrosRevisados, k.creadoEn],
        );
        for (const d of k.diferencias) {
          await c.query(
            `INSERT INTO conciliacion_diferencias (conciliacion_id, tipo, referencia, cobro_id,
               monto_qhatu_centimos, monto_pasarela_centimos) VALUES ($1, $2, $3, $4, $5, $6)`,
            [k.id, d.tipo, d.referencia, d.cobroId, d.montoQhatuCentimos, d.montoPasarelaCentimos],
          );
        }
      },
    },
    comisiones: {
      tasaVigente: async (categoria, fechaVigencia) => {
        const { rows } = await c.query(
          `SELECT tasa FROM comisiones WHERE categoria = $1 AND vigente_desde <= $2
            ORDER BY vigente_desde DESC LIMIT 1`,
          [categoria, fechaVigencia],
        );
        return rows[0] ? num(rows[0].tasa) : null;
      },
    },
    outbox: new OutboxPg(c, validador),
    eventos: new RegistroEventosProcesadosPg(c),
  };
}

// Unidad de trabajo sobre PostgreSQL: una transacción por llamada.
export class UnidadDeTrabajoPg implements UnidadDeTrabajo {
  constructor(
    private readonly pool: Pool,
    private readonly validador?: ValidadorEventos,
  ) {}

  ejecutar<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T> {
    return enTransaccion(this.pool, (cliente) => fn(crearTransaccionPg(cliente, this.validador)));
  }
}
