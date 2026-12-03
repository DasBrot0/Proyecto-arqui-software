import type { Pool, PoolClient } from 'pg';
import type { EstadoComun, Envio, EstadoEnvio } from '../../../dominio/modelo';
import type { OpcionTarifa, TxLogistica, UnidadDeTrabajo } from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';
import { OutboxPg, RegistroEventosProcesadosPg } from './outbox-pg';
import { enTransaccion } from './pool';

type Fila = Record<string, any>;

const aEnvio = (f: Fila): Envio => ({
  id: f.id,
  subpedidoId: f.subpedido_id,
  pedidoId: f.pedido_id,
  vendedorId: f.vendedor_id,
  compradorId: f.comprador_id,
  courierId: f.courier_id,
  guia: f.guia,
  estado: f.estado,
  distritoDestino: f.distrito_destino,
  direccionCifrada: f.direccion_cifrada,
  unidades: f.unidades,
  estadoActualizadoEn: f.estado_actualizado_en,
  entregadoEn: f.entregado_en,
});

const aHistorial = (f: Fila): EstadoEnvio => ({
  envioId: f.envio_id,
  estado: f.estado,
  estadoOriginal: f.estado_original,
  fechaCourier: f.fecha_courier,
  recibidoEn: f.recibido_en,
});

const aOpcion = (f: Fila): OpcionTarifa => ({
  courier: { id: f.id, nombre: f.nombre, modoIntegracion: f.modo_integracion, activo: f.activo },
  tarifa: {
    courierId: f.id,
    distritoOrigen: f.distrito_origen,
    distritoDestino: f.distrito_destino,
    tarifaBase: f.tarifa_base,
    tarifaKgAdicional: f.tarifa_kg_adicional,
    plazoDias: f.plazo_dias,
  },
});

// Tarifa vigente más barata por courier activo con cobertura en el destino
const SQL_OPCIONES = `
  SELECT * FROM (
    SELECT DISTINCT ON (c.id) c.id, c.nombre, c.modo_integracion, c.activo, t.distrito_origen,
           t.distrito_destino, t.tarifa_base, t.tarifa_kg_adicional, t.plazo_dias
      FROM tarifa t
      JOIN courier c ON c.id = t.courier_id AND c.activo
      JOIN cobertura cd ON cd.courier_id = c.id AND cd.distrito = t.distrito_destino AND cd.activo
     WHERE t.distrito_destino = $1 AND t.vigente_desde <= CURRENT_DATE
       AND ($2::text IS NULL OR (t.distrito_origen = $2 AND EXISTS (
             SELECT 1 FROM cobertura co WHERE co.courier_id = c.id AND co.distrito = $2 AND co.activo)))
     ORDER BY c.id, t.tarifa_base, t.vigente_desde DESC
  ) opciones ORDER BY tarifa_base`;

// Unidad de trabajo sobre PostgreSQL (base `logistica`)
export class AlmacenLogisticaPg implements UnidadDeTrabajo {
  constructor(
    private readonly pool: Pool,
    private readonly validador?: ValidadorEventos,
  ) {}

  ejecutar<T>(fn: (tx: TxLogistica) => Promise<T>): Promise<T> {
    return enTransaccion(this.pool, (cliente) => fn(this.tx(cliente)));
  }

  private tx(c: PoolClient): TxLogistica {
    const uno = async <T>(sql: string, params: unknown[], mapa: (f: Fila) => T) => {
      const { rows } = await c.query(sql, params);
      return rows[0] ? mapa(rows[0]) : null;
    };
    const varios = async <T>(sql: string, params: unknown[], mapa: (f: Fila) => T) =>
      (await c.query(sql, params)).rows.map(mapa);
    return {
      envios: {
        obtenerPorSubpedido: (id) =>
          uno('SELECT * FROM envio WHERE subpedido_id = $1 FOR UPDATE', [id], aEnvio),
        obtenerPorGuia: (courierId, guia) =>
          uno(
            'SELECT * FROM envio WHERE courier_id = $1 AND guia = $2 FOR UPDATE',
            [courierId, guia],
            aEnvio,
          ),
        listarPorPedido: (pedidoId) =>
          varios('SELECT * FROM envio WHERE pedido_id = $1 FOR UPDATE', [pedidoId], aEnvio),
        pendientesDeGuia: (limite) =>
          varios(
            `SELECT * FROM envio WHERE estado = 'CREADO' ORDER BY estado_actualizado_en
              LIMIT $1 FOR UPDATE SKIP LOCKED`,
            [limite],
            aEnvio,
          ),
        guardar: async (v) => {
          await c.query(
            `INSERT INTO envio (id, subpedido_id, pedido_id, vendedor_id, comprador_id, courier_id, guia,
               estado, distrito_destino, direccion_cifrada, unidades, estado_actualizado_en, entregado_en)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             ON CONFLICT (id) DO UPDATE SET courier_id = $6, guia = $7, estado = $8,
               estado_actualizado_en = $12, entregado_en = $13`,
            [
              v.id,
              v.subpedidoId,
              v.pedidoId,
              v.vendedorId,
              v.compradorId,
              v.courierId,
              v.guia,
              v.estado,
              v.distritoDestino,
              v.direccionCifrada,
              v.unidades,
              v.estadoActualizadoEn,
              v.entregadoEn,
            ],
          );
        },
        agregarHistorial: async (h) => {
          await c.query(
            `INSERT INTO estado_envio (envio_id, estado, estado_original, fecha_courier, recibido_en)
             VALUES ($1, $2, $3, $4, $5)`,
            [h.envioId, h.estado, h.estadoOriginal, h.fechaCourier, h.recibidoEn],
          );
        },
        historial: (envioId) =>
          varios(
            'SELECT * FROM estado_envio WHERE envio_id = $1 ORDER BY id',
            [envioId],
            aHistorial,
          ),
      },
      couriers: {
        obtener: (id) =>
          uno('SELECT * FROM courier WHERE id = $1', [id], (f) => ({
            id: f.id,
            nombre: f.nombre,
            modoIntegracion: f.modo_integracion,
            activo: f.activo,
          })),
        listar: () =>
          varios('SELECT * FROM courier ORDER BY id', [], (f) => ({
            id: f.id,
            nombre: f.nombre,
            modoIntegracion: f.modo_integracion,
            activo: f.activo,
          })),
        cambiarModo: async (id, modo) => {
          await c.query('UPDATE courier SET modo_integracion = $2 WHERE id = $1', [id, modo]);
        },
        equivalencias: async (courierId) => {
          const { rows } = await c.query(
            'SELECT estado_externo, estado_comun FROM equivalencia_estado WHERE courier_id = $1',
            [courierId],
          );
          return new Map(
            rows.map((f) => [
              String(f.estado_externo).toUpperCase(),
              f.estado_comun as EstadoComun,
            ]),
          );
        },
        transicionPermitida: async (origen, destino) => {
          const { rowCount } = await c.query(
            'SELECT 1 FROM transicion_permitida WHERE estado_origen = $1 AND estado_destino = $2',
            [origen, destino],
          );
          return (rowCount ?? 0) > 0;
        },
        tarifas: (origen, destino) => varios(SQL_OPCIONES, [destino, origen], aOpcion),
        candidatos: (destino) => varios(SQL_OPCIONES, [destino, null], aOpcion),
        tarifaRespaldo: (distrito) =>
          uno(
            'SELECT costo, plazo_dias FROM tarifa_respaldo WHERE distrito = $1',
            [distrito],
            (f) => ({
              costo: f.costo,
              plazoDias: f.plazo_dias,
            }),
          ),
      },
      outbox: new OutboxPg(c, this.validador),
      eventos: new RegistroEventosProcesadosPg(c),
    };
  }
}
