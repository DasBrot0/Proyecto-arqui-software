import { Pool, type PoolClient } from 'pg';

export function crearPool(url: string): Pool {
  return new Pool({ connectionString: url, max: 10 });
}

// Ejecuta fn dentro de una transacción: todo se guarda o nada (cambio + outbox + evento procesado).
export async function enTransaccion<T>(
  pool: Pool,
  fn: (cliente: PoolClient) => Promise<T>,
): Promise<T> {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const resultado = await fn(cliente);
    await cliente.query('COMMIT');
    return resultado;
  } catch (err) {
    await cliente.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    cliente.release();
  }
}
