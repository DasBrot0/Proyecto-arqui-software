import type { Pool, PoolClient } from 'pg';
import type { Entidad, EstadoPedido, Transicion } from '../../../dominio/estados';
import type { Pedido, Subpedido } from '../../../dominio/pedido';
import type {
  RepositorioPedidos,
  TransaccionPedidos,
  UnidadDeTrabajo,
} from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';
import { OutboxPg, RegistroEventosProcesadosPg } from './outbox-pg';
import { enTransaccion } from './pool';

type Ejecutor = Pool | PoolClient;

interface FilaPedido {
  id: string;
  comprador_id: string;
  estado: EstadoPedido;
  idempotency_key: string;
  distrito: string;
  direccion: string;
  correo: string | null;
  telefono: string | null;
  subtotal_centimos: string;
  envio_centimos: string;
  total_centimos: string;
  cobro_id: string | null;
  creado_en: Date;
}

interface FilaSubpedido {
  id: string;
  pedido_id: string;
  vendedor_id: string;
  estado: EstadoPedido;
  subtotal_centimos: string;
  envio_centimos: string;
  plazo_dias: number;
  tarifa_respaldo: boolean;
}

const SQL_SUBPEDIDOS = `SELECT id, pedido_id, vendedor_id, estado, subtotal_centimos, envio_centimos, plazo_dias,
  tarifa_respaldo FROM subpedido WHERE pedido_id = ANY($1::uuid[]) ORDER BY id`;
const SQL_ITEMS = `SELECT subpedido_id, producto_id, cantidad, precio_unitario_centimos
  FROM item WHERE subpedido_id = ANY($1::uuid[]) ORDER BY id`;

// Repositorio de pedidos sobre la base `pedidos` (PostgreSQL, `pg`).
export class RepositorioPedidosPg implements RepositorioPedidos {
  constructor(private readonly db: Ejecutor) {}

  async crear(p: Pedido): Promise<void> {
    await this.db.query(
      `INSERT INTO pedido (id, comprador_id, estado, idempotency_key, distrito, direccion, correo,
         telefono, subtotal_centimos, envio_centimos, total_centimos, creado_en)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        p.id,
        p.compradorId,
        p.estado,
        p.idempotencyKey,
        p.direccionEntrega.distrito,
        p.direccionEntrega.direccion,
        p.contacto.correo ?? null,
        p.contacto.telefono ?? null,
        p.subtotalCentimos,
        p.envioCentimos,
        p.totalCentimos,
        p.creadoEn,
      ],
    );
    await this.registrarHistorial('pedido', p.id, null, p.estado, 'Checkout');
    for (const sp of p.subpedidos) {
      await this.db.query(
        `INSERT INTO subpedido (id, pedido_id, vendedor_id, estado, subtotal_centimos, envio_centimos,
           plazo_dias, tarifa_respaldo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          sp.id,
          p.id,
          sp.vendedorId,
          sp.estado,
          sp.subtotalCentimos,
          sp.envioCentimos,
          sp.plazoDias,
          sp.tarifaRespaldo ?? false,
        ],
      );
      await this.registrarHistorial('subpedido', sp.id, null, sp.estado, 'Checkout');
      for (const i of sp.items) {
        await this.db.query(
          `INSERT INTO item (subpedido_id, producto_id, cantidad, precio_unitario_centimos)
           VALUES ($1, $2, $3, $4)`,
          [sp.id, i.productoId, i.cantidad, i.precioUnitarioCentimos],
        );
      }
    }
  }

  private async registrarHistorial(
    entidad: Entidad,
    id: string,
    origen: EstadoPedido | null,
    destino: EstadoPedido,
    motivo: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO historial_estado (entidad, entidad_id, estado_origen, estado_destino, motivo)
       VALUES ($1, $2, $3, $4, $5)`,
      [entidad, id, origen, destino, motivo],
    );
  }

  private async armar(filas: FilaPedido[]): Promise<Pedido[]> {
    if (filas.length === 0) return [];
    const subs = await this.cargarSubpedidos(
      (await this.db.query<FilaSubpedido>(SQL_SUBPEDIDOS, [filas.map((f) => f.id)])).rows,
    );
    return filas.map((f) => ({
      id: f.id,
      compradorId: f.comprador_id,
      estado: f.estado,
      idempotencyKey: f.idempotency_key,
      direccionEntrega: { distrito: f.distrito, direccion: f.direccion },
      contacto: { correo: f.correo ?? undefined, telefono: f.telefono ?? undefined },
      subtotalCentimos: Number(f.subtotal_centimos),
      envioCentimos: Number(f.envio_centimos),
      totalCentimos: Number(f.total_centimos),
      cobroId: f.cobro_id ?? undefined,
      creadoEn: f.creado_en,
      subpedidos: subs.filter((s) => s.pedidoId === f.id),
    }));
  }

  private async cargarSubpedidos(filas: FilaSubpedido[]): Promise<Subpedido[]> {
    if (filas.length === 0) return [];
    const { rows: items } = await this.db.query<{
      subpedido_id: string;
      producto_id: string;
      cantidad: number;
      precio_unitario_centimos: string;
    }>(SQL_ITEMS, [filas.map((f) => f.id)]);
    return filas.map((f) => ({
      id: f.id,
      pedidoId: f.pedido_id,
      vendedorId: f.vendedor_id,
      estado: f.estado,
      subtotalCentimos: Number(f.subtotal_centimos),
      envioCentimos: Number(f.envio_centimos),
      plazoDias: f.plazo_dias,
      tarifaRespaldo: f.tarifa_respaldo,
      items: items
        .filter((i) => i.subpedido_id === f.id)
        .map((i) => ({
          productoId: i.producto_id,
          cantidad: i.cantidad,
          precioUnitarioCentimos: Number(i.precio_unitario_centimos),
        })),
    }));
  }

  async obtener(id: string): Promise<Pedido | null> {
    // FOR UPDATE: dentro de una transacción serializa los eventos de un mismo pedido
    const { rows } = await this.db.query<FilaPedido>(
      'SELECT * FROM pedido WHERE id = $1 FOR UPDATE',
      [id],
    );
    return (await this.armar(rows))[0] ?? null;
  }

  async obtenerPorClave(compradorId: string, clave: string): Promise<Pedido | null> {
    const { rows } = await this.db.query<FilaPedido>(
      'SELECT * FROM pedido WHERE comprador_id = $1 AND idempotency_key = $2',
      [compradorId, clave],
    );
    return (await this.armar(rows))[0] ?? null;
  }

  async listarPorComprador(compradorId: string): Promise<Pedido[]> {
    const { rows } = await this.db.query<FilaPedido>(
      'SELECT * FROM pedido WHERE comprador_id = $1 ORDER BY creado_en DESC LIMIT 50',
      [compradorId],
    );
    return this.armar(rows);
  }

  async listarSubpedidosDeVendedor(vendedorId: string): Promise<Subpedido[]> {
    const { rows } = await this.db.query<FilaSubpedido>(
      `SELECT id, pedido_id, vendedor_id, estado, subtotal_centimos, envio_centimos, plazo_dias,
         tarifa_respaldo
         FROM subpedido WHERE vendedor_id = $1 ORDER BY actualizado_en DESC LIMIT 100`,
      [vendedorId],
    );
    return this.cargarSubpedidos(rows);
  }

  async obtenerSubpedido(id: string): Promise<Subpedido | null> {
    const { rows } = await this.db.query<FilaSubpedido>(
      `SELECT id, pedido_id, vendedor_id, estado, subtotal_centimos, envio_centimos, plazo_dias,
         tarifa_respaldo
         FROM subpedido WHERE id = $1`,
      [id],
    );
    return (await this.cargarSubpedidos(rows))[0] ?? null;
  }

  async asignarCobro(pedidoId: string, cobroId: string): Promise<void> {
    await this.db.query('UPDATE pedido SET cobro_id = $2, actualizado_en = now() WHERE id = $1', [
      pedidoId,
      cobroId,
    ]);
  }

  async cambiarEstado(
    entidad: Entidad,
    id: string,
    origen: EstadoPedido,
    destino: EstadoPedido,
    motivo: string,
  ): Promise<boolean> {
    // Transición condicional: si otro proceso ya cambió el estado, no se aplica
    const sql =
      entidad === 'pedido'
        ? 'UPDATE pedido SET estado = $3, actualizado_en = now() WHERE id = $1 AND estado = $2'
        : 'UPDATE subpedido SET estado = $3, actualizado_en = now() WHERE id = $1 AND estado = $2';
    const { rowCount } = await this.db.query(sql, [id, origen, destino]);
    if (rowCount !== 1) return false;
    await this.registrarHistorial(entidad, id, origen, destino, motivo);
    return true;
  }

  async transiciones(): Promise<Transicion[]> {
    const { rows } = await this.db.query<{
      entidad: Entidad;
      estado_origen: EstadoPedido;
      estado_destino: EstadoPedido;
      evento: string;
    }>('SELECT entidad, estado_origen, estado_destino, evento FROM transicion_estado');
    return rows.map((r) => ({
      entidad: r.entidad,
      origen: r.estado_origen,
      destino: r.estado_destino,
      evento: r.evento,
    }));
  }
}

export class UnidadDeTrabajoPg implements UnidadDeTrabajo {
  constructor(
    private readonly pool: Pool,
    private readonly validador?: ValidadorEventos,
  ) {}

  ejecutar<T>(fn: (tx: TransaccionPedidos) => Promise<T>): Promise<T> {
    return enTransaccion(this.pool, (cliente) =>
      fn({
        pedidos: new RepositorioPedidosPg(cliente),
        outbox: new OutboxPg(cliente, this.validador),
        eventos: new RegistroEventosProcesadosPg(cliente),
      }),
    );
  }
}
