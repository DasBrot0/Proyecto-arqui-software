import type { Pool, PoolClient } from 'pg';
import type { OrdenBasica } from '../../../dominio/busqueda-basica';
import type { Categoria, ProductoCatalogo } from '../../../dominio/catalogo';
import type { Carga, Transaccion, UnidadDeTrabajo } from '../../../dominio/puertos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';
import { OutboxPg, RegistroEventosProcesadosPg } from './outbox-pg';
import { enTransaccion } from './pool';

// Repositorio de catálogo sobre PostgreSQL (base `catalogo`). Todas las consultas usan parámetros.

type Ejecutor = Pick<PoolClient, 'query'>;

const COLUMNAS = `id, vendedor_id, categoria_id, titulo, descripcion, precio, stock, activo,
  oculto_por_suspension, estado_moderacion, atributos, unidades_vendidas, version, actualizado_en`;

// Upsert armado una sola vez con constantes del módulo; los valores siempre van como parámetros.
const SQL_GUARDAR_PRODUCTO = `INSERT INTO producto (${COLUMNAS})
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
  ON CONFLICT (id) DO UPDATE SET categoria_id = $3, titulo = $4, descripcion = $5,
    precio = $6, stock = $7, activo = $8, oculto_por_suspension = $9,
    estado_moderacion = $10, atributos = $11, unidades_vendidas = $12, version = $13,
    actualizado_en = $14`;

// Búsqueda básica de respaldo (ESC-CAT-01, 004_busqueda_basica.sql). El orden se elige por nombre
// entre cláusulas fijas; nunca se arma con texto del usuario.
export const TIMEOUT_BUSQUEDA_BASICA_MS = 1500;
const ORDEN_BUSQUEDA_BASICA: Record<OrdenBasica, string> = {
  relevancia: 'en_titulo DESC, unidades_vendidas DESC, id',
  precio_asc: 'precio ASC, id',
  precio_desc: 'precio DESC, id',
  mas_vendidos: 'unidades_vendidas DESC, id',
};
// En LIKE, % y _ son comodines y \ es el carácter de escape
const escaparLike = (palabra: string) => palabra.replace(/[\\%_]/g, (c) => `\\${c}`);

interface FilaProducto {
  id: string;
  vendedor_id: string;
  categoria_id: string | null;
  titulo: string;
  descripcion: string;
  precio: string;
  stock: number;
  activo: boolean;
  oculto_por_suspension: boolean;
  estado_moderacion: ProductoCatalogo['estadoModeracion'];
  atributos: Record<string, unknown>;
  unidades_vendidas: number;
  version: number;
  actualizado_en: Date;
}

export function aProducto(f: FilaProducto): ProductoCatalogo {
  return {
    id: f.id,
    vendedorId: f.vendedor_id,
    categoriaId: f.categoria_id,
    titulo: f.titulo,
    descripcion: f.descripcion,
    precio: Number(f.precio),
    stock: f.stock,
    activo: f.activo,
    ocultoPorSuspension: f.oculto_por_suspension,
    estadoModeracion: f.estado_moderacion,
    atributos: f.atributos,
    unidadesVendidas: f.unidades_vendidas,
    version: f.version,
    actualizadoEn: f.actualizado_en,
  };
}

interface FilaCarga {
  id: string;
  vendedor_id: string;
  archivo: string;
  estado: Carga['estado'];
  cancelar: boolean;
  filas_leidas: number;
  filas_validas: number;
  filas_rechazadas: number;
  errores: Carga['errores'];
  creado_en: Date;
}

const aCarga = (f: FilaCarga): Carga => ({
  id: f.id,
  vendedorId: f.vendedor_id,
  archivo: f.archivo,
  estado: f.estado,
  cancelar: f.cancelar,
  filasLeidas: f.filas_leidas,
  filasValidas: f.filas_validas,
  filasRechazadas: f.filas_rechazadas,
  errores: f.errores,
  creadoEn: f.creado_en,
});

// Las filas preparadas guardan el producto como JSON; las fechas vuelven como texto.
const desdeJson = (p: ProductoCatalogo): ProductoCatalogo => ({
  ...p,
  actualizadoEn: new Date(p.actualizadoEn),
});

function transaccion(c: Ejecutor, validador?: ValidadorEventos): Transaccion {
  const productos = async (sql: string, params: unknown[]) =>
    (await c.query<FilaProducto>(sql, params)).rows.map(aProducto);
  return {
    productos: {
      buscarPorIds: (ids) =>
        productos(`SELECT ${COLUMNAS} FROM producto WHERE id = ANY($1::uuid[])`, [ids]),
      obtener: async (id) =>
        (await productos(`SELECT ${COLUMNAS} FROM producto WHERE id = $1`, [id]))[0] ?? null,
      porVendedor: (vendedorId) =>
        productos(
          `SELECT ${COLUMNAS} FROM producto WHERE vendedor_id = $1 ORDER BY actualizado_en DESC`,
          [vendedorId],
        ),
      listar: (pagina, tamano) =>
        productos(`SELECT ${COLUMNAS} FROM producto ORDER BY id LIMIT $1 OFFSET $2`, [
          tamano,
          (pagina - 1) * tamano,
        ]),
      // Misma regla que esVisible(); usa el índice producto_categoria (003_navegacion_categorias.sql)
      visiblesPorCategoria: (categoriaId, pagina, tamano) =>
        productos(
          `SELECT ${COLUMNAS} FROM producto
           WHERE categoria_id = $1 AND activo AND NOT oculto_por_suspension
             AND estado_moderacion = 'publicado'
           ORDER BY actualizado_en DESC LIMIT $2 OFFSET $3`,
          [categoriaId, tamano, (pagina - 1) * tamano],
        ),
      buscarTexto: async (f) => {
        const params: unknown[] = [];
        const param = (valor: unknown) => {
          params.push(valor);
          return `$${params.length}`;
        };
        // Mismas condiciones que el índice parcial producto_texto_trgm para que se use
        const condiciones = [
          `activo AND NOT oculto_por_suspension AND estado_moderacion = 'publicado'`,
        ];
        const enTitulo: string[] = [];
        for (const palabra of f.palabras) {
          const patron = param(`%${escaparLike(palabra)}%`);
          condiciones.push(`texto_busqueda(titulo, descripcion) LIKE ${patron}`);
          enTitulo.push(`texto_busqueda(titulo, '') LIKE ${patron}`);
        }
        if (f.categoriaId) condiciones.push(`categoria_id = ${param(f.categoriaId)}`);
        if (f.precioMin !== undefined) condiciones.push(`precio >= ${param(f.precioMin)}`);
        if (f.precioMax !== undefined) condiciones.push(`precio <= ${param(f.precioMax)}`);
        if (f.soloConStock) condiciones.push('stock > 0');
        // El texto de la consulta solo se arma con constantes de este módulo; los valores del
        // usuario siempre van como parámetros
        const sql = `SELECT ${COLUMNAS},
            ${enTitulo.length ? enTitulo.join(' AND ') : 'true'} AS en_titulo,
            count(*) OVER () AS total
          FROM producto WHERE ${condiciones.join(' AND ')}
          ORDER BY ${ORDEN_BUSQUEDA_BASICA[f.orden]}
          LIMIT ${param(f.tamano)} OFFSET ${param((f.pagina - 1) * f.tamano)}`;
        // Solo tiene efecto dentro de una transacción: el caso de uso la llama con uow.ejecutar.
        // Si PostgreSQL tarda más, cancela la consulta en el servidor (no solo deja de esperarla).
        await c.query('SET TRANSACTION READ ONLY');
        // set_config(..., true) equivale a SET LOCAL y admite el valor como parámetro
        await c.query("SELECT set_config('statement_timeout', $1, true)", [
          `${TIMEOUT_BUSQUEDA_BASICA_MS}ms`,
        ]);
        const { rows } = await c.query<FilaProducto & { total: string }>(sql, params);
        return { total: Number(rows[0]?.total ?? 0), productos: rows.map(aProducto) };
      },
      guardar: async (p) => {
        await c.query(SQL_GUARDAR_PRODUCTO, [
          p.id,
          p.vendedorId,
          p.categoriaId,
          p.titulo,
          p.descripcion,
          p.precio,
          p.stock,
          p.activo,
          p.ocultoPorSuspension,
          p.estadoModeracion,
          JSON.stringify(p.atributos),
          p.unidadesVendidas,
          p.version,
          p.actualizadoEn,
        ]);
      },
      // Bloquea la fila: dos pagos simultáneos del mismo producto se aplican uno tras otro
      descontarStock: async (id, cantidad) => {
        const { rows } = await c.query<{ stock: number }>(
          'SELECT stock FROM producto WHERE id = $1 FOR UPDATE',
          [id],
        );
        if (rows.length === 0) return null;
        const descontado = Math.min(rows[0].stock, cantidad);
        const [producto] = await productos(
          `UPDATE producto SET stock = stock - $2, unidades_vendidas = unidades_vendidas + $2,
             version = version + 1, actualizado_en = now()
           WHERE id = $1 RETURNING ${COLUMNAS}`,
          [id, descontado],
        );
        return { producto, descontado };
      },
      reponerStock: async (id, cantidad) =>
        (
          await productos(
            `UPDATE producto SET stock = stock + $2,
               unidades_vendidas = GREATEST(unidades_vendidas - $2, 0),
               version = version + 1, actualizado_en = now()
             WHERE id = $1 RETURNING ${COLUMNAS}`,
            [id, cantidad],
          )
        )[0] ?? null,
      ocultarPorVendedor: (vendedorId) =>
        productos(
          `UPDATE producto SET oculto_por_suspension = true, version = version + 1,
             actualizado_en = now()
           WHERE vendedor_id = $1 AND NOT oculto_por_suspension RETURNING ${COLUMNAS}`,
          [vendedorId],
        ),
    },
    categorias: {
      listar: async () =>
        (
          await c.query<Categoria>(
            'SELECT id, nombre, padre_id AS "padreId" FROM categoria ORDER BY nombre',
          )
        ).rows,
      obtener: async (id) =>
        (
          await c.query<Categoria>(
            'SELECT id, nombre, padre_id AS "padreId" FROM categoria WHERE id = $1',
            [id],
          )
        ).rows[0] ?? null,
      guardar: async (cat) => {
        await c.query(
          `INSERT INTO categoria (id, nombre, padre_id) VALUES ($1, $2, $3)
           ON CONFLICT (id) DO UPDATE SET nombre = $2, padre_id = $3, actualizado_en = now()`,
          [cat.id, cat.nombre, cat.padreId],
        );
      },
    },
    movimientos: {
      registrar: async (pedidoId, productoId, cantidad, tipo) => {
        await c.query(
          `INSERT INTO movimiento_stock (pedido_id, producto_id, cantidad, tipo)
           VALUES ($1, $2, $3, $4)`,
          [pedidoId, productoId, cantidad, tipo],
        );
      },
      porReponer: async (pedidoId) =>
        (
          await c.query<{ productoId: string; cantidad: number }>(
            `SELECT producto_id AS "productoId",
                    SUM(CASE WHEN tipo = 'DESCUENTO' THEN cantidad ELSE -cantidad END)::int
                      AS cantidad
               FROM movimiento_stock WHERE pedido_id = $1
              GROUP BY producto_id
             HAVING SUM(CASE WHEN tipo = 'DESCUENTO' THEN cantidad ELSE -cantidad END) > 0`,
            [pedidoId],
          )
        ).rows,
    },
    reglas: {
      activas: async () =>
        (
          await c.query<{ tipo: 'termino' | 'expresion'; valor: string }>(
            'SELECT tipo, valor FROM regla_moderacion WHERE activo',
          )
        ).rows,
    },
    cargas: {
      crear: async (k) => {
        await c.query(
          'INSERT INTO carga (id, vendedor_id, archivo, estado) VALUES ($1, $2, $3, $4)',
          [k.id, k.vendedorId, k.archivo, k.estado],
        );
      },
      obtener: async (id) => {
        const { rows } = await c.query<FilaCarga>('SELECT * FROM carga WHERE id = $1', [id]);
        return rows[0] ? aCarga(rows[0]) : null;
      },
      tomarPendiente: async () => {
        const { rows } = await c.query<FilaCarga>(
          `UPDATE carga SET estado = 'PROCESANDO', actualizado_en = now()
            WHERE id = (SELECT id FROM carga WHERE estado = 'PENDIENTE' ORDER BY creado_en
                         LIMIT 1 FOR UPDATE SKIP LOCKED)
            RETURNING *`,
        );
        return rows[0] ? aCarga(rows[0]) : null;
      },
      solicitarCancelacion: async (id) => {
        await c.query('UPDATE carga SET cancelar = true, actualizado_en = now() WHERE id = $1', [
          id,
        ]);
      },
      actualizarProgreso: async (id, p) => {
        await c.query(
          `UPDATE carga SET filas_leidas = $2, filas_validas = $3, filas_rechazadas = $4,
             errores = $5, actualizado_en = now() WHERE id = $1`,
          [id, p.filasLeidas, p.filasValidas, p.filasRechazadas, JSON.stringify(p.errores)],
        );
      },
      guardarFilas: async (id, lista) => {
        for (const p of lista) {
          await c.query(
            'INSERT INTO carga_fila (carga_id, producto_id, datos) VALUES ($1, $2, $3)',
            [id, p.id, JSON.stringify(p)],
          );
        }
      },
      filasPreparadas: async (id) =>
        (
          await c.query<{ datos: ProductoCatalogo }>(
            'SELECT datos FROM carga_fila WHERE carga_id = $1',
            [id],
          )
        ).rows.map((f) => desdeJson(f.datos)),
      descartarFilas: async (id) => {
        await c.query('DELETE FROM carga_fila WHERE carga_id = $1', [id]);
      },
      finalizar: async (id, estado) => {
        await c.query('UPDATE carga SET estado = $2, actualizado_en = now() WHERE id = $1', [
          id,
          estado,
        ]);
      },
    },
    outbox: new OutboxPg(c as PoolClient, validador),
    eventos: new RegistroEventosProcesadosPg(c as PoolClient),
  };
}

export class AlmacenCatalogoPg implements UnidadDeTrabajo {
  constructor(
    private readonly pool: Pool,
    private readonly validador?: ValidadorEventos,
  ) {}

  ejecutar<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T> {
    return enTransaccion(this.pool, (cliente) => fn(transaccion(cliente, this.validador)));
  }

  // Lectura sin BEGIN, contra la instancia principal (precio y stock siempre vigentes)
  leer<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T> {
    return fn(transaccion(this.pool as unknown as Ejecutor, this.validador));
  }
}
