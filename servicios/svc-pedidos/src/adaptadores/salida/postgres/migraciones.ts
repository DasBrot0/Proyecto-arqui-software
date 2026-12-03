import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { enTransaccion } from './pool';

// Aplica al arrancar los archivos de migraciones/ en orden; cada uno una sola vez.
export const DIRECTORIO_MIGRACIONES = path.resolve(__dirname, '../../../../migraciones');

export async function aplicarMigraciones(
  pool: Pool,
  directorio: string = DIRECTORIO_MIGRACIONES,
): Promise<string[]> {
  await enTransaccion(pool, async (cliente) => {
    await cliente.query('SELECT pg_advisory_xact_lock(4242)');

    await cliente.query(`CREATE TABLE IF NOT EXISTS migracion_aplicada (
    nombre TEXT PRIMARY KEY,
    aplicada_en TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  });
  const aplicadas: string[] = [];
  const archivos = readdirSync(directorio)
    .filter((a) => a.endsWith('.sql'))
    .sort();
  for (const archivo of archivos) {
    await enTransaccion(pool, async (cliente) => {
      // Bloqueo para que dos tareas que arrancan a la vez no apliquen la misma migración
      await cliente.query('SELECT pg_advisory_xact_lock(4242)');
      const { rowCount } = await cliente.query(
        'SELECT 1 FROM migracion_aplicada WHERE nombre = $1',
        [archivo],
      );
      if (rowCount) return;
      await cliente.query(readFileSync(path.join(directorio, archivo), 'utf8'));
      await cliente.query('INSERT INTO migracion_aplicada (nombre) VALUES ($1)', [archivo]);
      aplicadas.push(archivo);
    });
  }
  return aplicadas;
}
