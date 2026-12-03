import type Redis from 'ioredis';
import { Counter } from 'prom-client';
import type { CachePerfiles } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';
import { registro } from '../../../observabilidad/metricas';

// ESC-VEN-03 (rendimiento) y degradación si Redis cae: el perfil sigue saliendo de PostgreSQL.
// Adaptador de caché del perfil sobre Redis (ElastiCache, ADR-TAC-VEN-03). Nunca lanza: si Redis no responde
// en 50 ms o falla, se registra y se devuelve null para que el caso de uso lea de PostgreSQL.
export const TIMEOUT_REDIS_MS = 50;

type ClienteRedis = Pick<Redis, 'get' | 'set' | 'del'>;

const operaciones = new Counter({
  name: 'cache_operaciones_total',
  help: 'Operaciones de la caché de perfiles por tipo y resultado (acierto, fallo, error)',
  labelNames: ['operacion', 'resultado'] as const,
  registers: [registro],
});

function conTimeout<T>(promesa: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolver, rechazar) => {
    const t = setTimeout(() => rechazar(new Error(`Redis no respondió en ${ms} ms`)), ms);
    promesa.then(
      (v) => {
        clearTimeout(t);
        resolver(v);
      },
      (e) => {
        clearTimeout(t);
        rechazar(e);
      },
    );
  });
}

export class CacheRedis implements CachePerfiles {
  constructor(
    private readonly redis: ClienteRedis,
    private readonly timeoutMs = TIMEOUT_REDIS_MS,
  ) {}

  async obtener<T>(clave: string): Promise<T | null> {
    try {
      const valor = await conTimeout(this.redis.get(clave), this.timeoutMs);
      operaciones.inc({ operacion: 'obtener', resultado: valor === null ? 'fallo' : 'acierto' });
      return valor === null ? null : (JSON.parse(valor) as T);
    } catch (err) {
      operaciones.inc({ operacion: 'obtener', resultado: 'error' });
      log('warn', 'Caché no disponible; se lee de la base', { clave, error: String(err) });
      return null;
    }
  }

  async guardar(clave: string, valor: unknown, ttlSegundos: number): Promise<void> {
    try {
      await conTimeout(
        this.redis.set(clave, JSON.stringify(valor), 'EX', ttlSegundos),
        this.timeoutMs,
      );
      operaciones.inc({ operacion: 'guardar', resultado: 'ok' });
    } catch (err) {
      operaciones.inc({ operacion: 'guardar', resultado: 'error' });
      log('warn', 'No se pudo guardar en la caché', { clave, error: String(err) });
    }
  }

  // Si la invalidación falla, el TTL corto (30 s, ADR-TAC-VEN-03) acota el dato viejo.
  async invalidar(...claves: string[]): Promise<void> {
    if (claves.length === 0) return;
    try {
      await conTimeout(this.redis.del(...claves), this.timeoutMs);
      operaciones.inc({ operacion: 'invalidar', resultado: 'ok' });
    } catch (err) {
      operaciones.inc({ operacion: 'invalidar', resultado: 'error' });
      log('warn', 'No se pudo invalidar la caché', { claves, error: String(err) });
    }
  }
}
