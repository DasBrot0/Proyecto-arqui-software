import type { Pool, PoolClient } from 'pg';
import type {
  Disputa,
  MensajeDisputa,
  Resena,
  SubpedidoEntregado,
  Vendedor,
} from '../../../dominio/modelo';
import type { TxVendedores, UnidadDeTrabajo } from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';
import { OutboxPg, RegistroEventosProcesadosPg } from './outbox-pg';
import { enTransaccion } from './pool';

type Fila = Record<string, any>;

const aVendedor = (f: Fila): Vendedor => ({
  id: f.id,
  nombre: f.nombre,
  tipoDocumento: f.tipo_documento,
  documentoCifrado: f.documento_cifrado,
  documentoIndice: f.documento_indice,
  categoria: f.categoria,
  estado: f.estado,
  motivo: f.motivo,
  intentosVerificacion: f.intentos_verificacion,
  proximoIntentoEn: f.proximo_intento_en,
  creadoEn: f.creado_en,
  actualizadoEn: f.actualizado_en,
});

const aEntrega = (f: Fila): SubpedidoEntregado => ({
  subpedidoId: f.subpedido_id,
  pedidoId: f.pedido_id,
  vendedorId: f.vendedor_id,
  compradorId: f.comprador_id,
  entregadoEn: f.entregado_en,
});

const aResena = (f: Fila): Resena => ({
  id: f.id,
  subpedidoId: f.subpedido_id,
  vendedorId: f.vendedor_id,
  compradorId: f.comprador_id,
  calificacion: f.calificacion,
  comentario: f.comentario,
  creadaEn: f.creada_en,
});

const aDisputa = (f: Fila): Disputa => ({
  id: f.id,
  subpedidoId: f.subpedido_id,
  pedidoId: f.pedido_id,
  vendedorId: f.vendedor_id,
  compradorId: f.comprador_id,
  motivo: f.motivo,
  evidencias: f.evidencias,
  estado: f.estado,
  resolucion: f.resolucion,
  montoReembolso: f.monto_reembolso,
  abiertaEn: f.abierta_en,
  resueltaEn: f.resuelta_en,
  resueltaPor: f.resuelta_por,
});

const aMensaje = (f: Fila): MensajeDisputa => ({
  id: f.id,
  disputaId: f.disputa_id,
  autorId: f.autor_id,
  texto: f.texto,
  evidenciaRef: f.evidencia_ref,
  creadoEn: f.creado_en,
});

// Unidad de trabajo sobre PostgreSQL (base `vendedores`): todos los repositorios usan el mismo
// cliente, de modo que el cambio, el outbox y el evento procesado se confirman juntos.
export class AlmacenVendedoresPg implements UnidadDeTrabajo {
  constructor(
    private readonly pool: Pool,
    private readonly validador?: ValidadorEventos,
  ) {}

  ejecutar<T>(fn: (tx: TxVendedores) => Promise<T>): Promise<T> {
    return enTransaccion(this.pool, (cliente) => fn(this.tx(cliente)));
  }

  private tx(c: PoolClient): TxVendedores {
    const uno = async <T>(sql: string, params: unknown[], mapa: (f: Fila) => T) => {
      const { rows } = await c.query(sql, params);
      return rows[0] ? mapa(rows[0]) : null;
    };
    return {
      vendedores: {
        obtener: (id) => uno('SELECT * FROM vendedor WHERE id = $1', [id], aVendedor),
        obtenerPorIndice: (indice) =>
          uno('SELECT * FROM vendedor WHERE documento_indice = $1', [indice], aVendedor),
        guardar: async (v) => {
          await c.query(
            `INSERT INTO vendedor (id, nombre, tipo_documento, documento_cifrado, documento_indice,
               categoria, estado, motivo, intentos_verificacion, proximo_intento_en, creado_en, actualizado_en)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             ON CONFLICT (id) DO UPDATE SET estado = $7, motivo = $8, intentos_verificacion = $9,
               proximo_intento_en = $10, actualizado_en = $12`,
            [
              v.id,
              v.nombre,
              v.tipoDocumento,
              v.documentoCifrado,
              v.documentoIndice,
              v.categoria,
              v.estado,
              v.motivo,
              v.intentosVerificacion,
              v.proximoIntentoEn,
              v.creadoEn,
              v.actualizadoEn,
            ],
          );
        },
        // ESC-VEN-01 (ADR-TAC-VEN-01): solo los pendientes cuyo reintento ya venció.
        // SKIP LOCKED: dos tareas (2 instancias) no verifican al mismo vendedor
        pendientesDeVerificacion: async (ahora, limite) => {
          const { rows } = await c.query(
            `SELECT * FROM vendedor WHERE estado = 'PENDIENTE' AND proximo_intento_en <= $1
              ORDER BY proximo_intento_en LIMIT $2 FOR UPDATE SKIP LOCKED`,
            [ahora, limite],
          );
          return rows.map(aVendedor);
        },
        listarPorEstado: async (estado) => {
          const { rows } = await c.query(
            'SELECT * FROM vendedor WHERE estado = $1 ORDER BY actualizado_en',
            [estado],
          );
          return rows.map(aVendedor);
        },
      },
      entregas: {
        obtener: (id) =>
          uno('SELECT * FROM subpedido_entregado WHERE subpedido_id = $1', [id], aEntrega),
        guardar: async (e) => {
          await c.query(
            `INSERT INTO subpedido_entregado (subpedido_id, pedido_id, vendedor_id, comprador_id, entregado_en)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (subpedido_id) DO NOTHING`,
            [e.subpedidoId, e.pedidoId, e.vendedorId, e.compradorId, e.entregadoEn],
          );
        },
      },
      resenas: {
        existeParaSubpedido: async (id) => {
          const { rowCount } = await c.query('SELECT 1 FROM resena WHERE subpedido_id = $1', [id]);
          return (rowCount ?? 0) > 0;
        },
        guardar: async (r) => {
          await c.query(
            `INSERT INTO resena (id, subpedido_id, vendedor_id, comprador_id, calificacion, comentario, creada_en)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              r.id,
              r.subpedidoId,
              r.vendedorId,
              r.compradorId,
              r.calificacion,
              r.comentario,
              r.creadaEn,
            ],
          );
        },
        listarPorVendedor: async (vendedorId, limite) => {
          const { rows } = await c.query(
            'SELECT * FROM resena WHERE vendedor_id = $1 ORDER BY creada_en DESC LIMIT $2',
            [vendedorId, limite],
          );
          return rows.map(aResena);
        },
      },
      reputacion: {
        obtener: (id) =>
          uno('SELECT * FROM reputacion WHERE vendedor_id = $1', [id], (f) => ({
            vendedorId: f.vendedor_id,
            cantidad: f.cantidad,
            suma: f.suma,
          })),
        sumar: async (vendedorId, calificacion) => {
          const { rows } = await c.query(
            `INSERT INTO reputacion (vendedor_id, cantidad, suma) VALUES ($1, 1, $2)
             ON CONFLICT (vendedor_id) DO UPDATE
               SET cantidad = reputacion.cantidad + 1, suma = reputacion.suma + $2
             RETURNING cantidad, suma`,
            [vendedorId, calificacion],
          );
          return { vendedorId, cantidad: rows[0].cantidad, suma: rows[0].suma };
        },
      },
      disputas: {
        obtener: (id) => uno('SELECT * FROM disputa WHERE id = $1', [id], aDisputa),
        abiertaParaSubpedido: (id) =>
          uno(
            "SELECT * FROM disputa WHERE subpedido_id = $1 AND estado = 'ABIERTA'",
            [id],
            aDisputa,
          ),
        guardar: async (d) => {
          await c.query(
            `INSERT INTO disputa (id, subpedido_id, pedido_id, vendedor_id, comprador_id, motivo,
               evidencias, estado, resolucion, monto_reembolso, abierta_en, resuelta_en, resuelta_por)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             ON CONFLICT (id) DO UPDATE SET estado = $8, resolucion = $9, monto_reembolso = $10,
               resuelta_en = $12, resuelta_por = $13`,
            [
              d.id,
              d.subpedidoId,
              d.pedidoId,
              d.vendedorId,
              d.compradorId,
              d.motivo,
              JSON.stringify(d.evidencias),
              d.estado,
              d.resolucion,
              d.montoReembolso,
              d.abiertaEn,
              d.resueltaEn,
              d.resueltaPor,
            ],
          );
        },
        listarPorEstado: async (estado) => {
          const { rows } = await c.query(
            'SELECT * FROM disputa WHERE estado = $1 ORDER BY abierta_en',
            [estado],
          );
          return rows.map(aDisputa);
        },
        agregarMensaje: async (m) => {
          await c.query(
            `INSERT INTO disputa_mensaje (id, disputa_id, autor_id, texto, evidencia_ref, creado_en)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [m.id, m.disputaId, m.autorId, m.texto, m.evidenciaRef, m.creadoEn],
          );
        },
        mensajes: async (disputaId) => {
          const { rows } = await c.query(
            'SELECT * FROM disputa_mensaje WHERE disputa_id = $1 ORDER BY creado_en',
            [disputaId],
          );
          return rows.map(aMensaje);
        },
      },
      outbox: new OutboxPg(c, this.validador),
      eventos: new RegistroEventosProcesadosPg(c),
    };
  }
}
