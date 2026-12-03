import Redis from 'ioredis';
import { AlmacenArchivosDisco } from './adaptadores/salida/archivos/almacen-archivos-disco';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { AlmacenCatalogoPg } from './adaptadores/salida/postgres/almacen-pg';
import { aplicarMigraciones } from './adaptadores/salida/postgres/migraciones';
import { crearPool } from './adaptadores/salida/postgres/pool';
import { CacheRedis } from './adaptadores/salida/redis/cache-redis';
import { SanitizadorHtml } from './adaptadores/salida/terceros/sanitizador-html';
import type { Config } from './config';
import type { Cache } from './dominio/puertos';
import { log } from './observabilidad/log';

// Sin Redis configurado, la caché siempre falla y todo se lee de la base.
const sinCache: Cache = {
  obtener: async () => null,
  guardar: async () => undefined,
  invalidar: async () => undefined,
};

// Raíz de composición compartida por la API (index.ts) y el worker (worker.ts): conecta los
// puertos del dominio con los adaptadores reales.
export async function componer(config: Config) {
  if (!config.databaseUrl) throw new Error('Falta DATABASE_URL');
  const pool = crearPool(config.databaseUrl);
  const aplicadas = await aplicarMigraciones(pool);
  if (aplicadas.length) log('info', 'Migraciones aplicadas', { aplicadas });
  const validador = new ValidadorEventos();
  const redis = config.redisUrl
    ? new Redis(config.redisUrl, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 1000,
      })
    : undefined;
  redis?.on('error', (err) => log('warn', 'Redis no disponible', { error: String(err) }));
  return {
    pool,
    validador,
    uow: new AlmacenCatalogoPg(pool, validador),
    cache: redis ? new CacheRedis(redis) : sinCache,
    sanitizador: new SanitizadorHtml(),
    archivos: new AlmacenArchivosDisco(config.cargasDirectorio),
  };
}
