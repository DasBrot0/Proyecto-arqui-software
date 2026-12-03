import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { AlmacenArchivosDisco } from '../../src/adaptadores/salida/archivos/almacen-archivos-disco';
import { CacheRedis } from '../../src/adaptadores/salida/redis/cache-redis';
import { leerConfig } from '../../src/config';

function redisFalso() {
  const datos = new Map<string, string>();
  return {
    datos,
    get: vi.fn(async (k: string) => datos.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => {
      datos.set(k, v);
      return 'OK' as const;
    }),
    del: vi.fn(async (...ks: string[]) => {
      ks.forEach((k) => datos.delete(k));
      return ks.length;
    }),
  };
}

describe('CacheRedis', () => {
  it('guarda con TTL, lee e invalida', async () => {
    const redis = redisFalso();
    const cache = new CacheRedis(redis as never);
    await cache.guardar('cat:producto:1', { a: 1 }, 60);
    expect(redis.set).toHaveBeenCalledWith('cat:producto:1', '{"a":1}', 'EX', 60);
    expect(await cache.obtener('cat:producto:1')).toEqual({ a: 1 });
    expect(await cache.obtener('cat:producto:2')).toBeNull();
    await cache.invalidar('cat:producto:1');
    await cache.invalidar();
    expect(redis.datos.size).toBe(0);
  });

  it('nunca lanza: si Redis falla o tarda más de 50 ms devuelve null', async () => {
    const lento = {
      get: () => new Promise<string>((r) => setTimeout(() => r('{}'), 200)),
      set: async () => {
        throw new Error('caído');
      },
      del: async () => {
        throw new Error('caído');
      },
    };
    const cache = new CacheRedis(lento as never);
    expect(await cache.obtener('x')).toBeNull();
    await expect(cache.guardar('x', 1, 60)).resolves.toBeUndefined();
    await expect(cache.invalidar('x')).resolves.toBeUndefined();
  });
});

describe('AlmacenArchivosDisco', () => {
  let raiz = '';
  afterAll(async () => {
    if (raiz) await rm(raiz, { recursive: true, force: true });
  });

  it('guarda y lee archivos y rechaza rutas fuera de la raíz', async () => {
    raiz = await mkdtemp(path.join(os.tmpdir(), 'qhatu-prueba-'));
    const almacen = new AlmacenArchivosDisco(raiz);
    await almacen.guardar('cargas/v1/a.csv', 'hola');
    expect(await almacen.leer('cargas/v1/a.csv')).toBe('hola');
    await expect(almacen.leer('../fuera.csv')).rejects.toThrow('Clave de archivo inválida');
  });
});

describe('config', () => {
  it('lee las variables con valores por defecto', () => {
    const config = leerConfig({ PORT: '4000', PORCENTAJE_FALLAS: '5' });
    expect(config).toMatchObject({ puerto: 4000, porcentajeFallas: 5, intervaloOutboxMs: 1000 });
  });
});
