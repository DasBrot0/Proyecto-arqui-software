import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, describe, it, expect } from 'vitest';
import { CarritoRedis, PREFIJO_CARRITO } from '../../src/adaptadores/salida/redis/carrito-redis';

const cliente = new Redis(process.env.REDIS_URL_PRUEBAS ?? 'redis://127.0.0.1:6379', {
  lazyConnect: true,
  connectTimeout: 500,
  retryStrategy: () => null,
  maxRetriesPerRequest: 0,
});
cliente.on('error', () => {});
let disponible = false;
try {
  await cliente.connect();
  disponible = (await cliente.ping()) === 'PONG';
} catch {}
afterAll(() => cliente.disconnect());
describe.skipIf(!disponible)('Carrito con Redis real', () => {
  it('elimina y restaura atómicamente, con TTL y protección ante reintentos', async () => {
    const usuario = randomUUID(),
      producto = randomUUID(),
      carrito = new CarritoRedis(cliente);
    const clave = PREFIJO_CARRITO + usuario;
    try {
      await carrito.poner(usuario, producto, 7);
      await carrito.quitar(usuario, producto);
      expect(await cliente.pttl(clave + ':deshacer:' + producto)).toBeGreaterThan(0);
      expect(await cliente.pttl(clave + ':deshacer:' + producto)).toBeLessThanOrEqual(10000);
      expect(await carrito.obtener(usuario)).toEqual([]);
      const resultados = await Promise.all([
        carrito.deshacer(usuario, producto),
        carrito.deshacer(usuario, producto),
      ]);
      expect(resultados.filter(Boolean)).toHaveLength(1);
      expect(await carrito.obtener(usuario)).toEqual([{ productoId: producto, cantidad: 7 }]);
      await carrito.quitar(usuario, producto);
      await cliente.pexpire(clave + ':deshacer:' + producto, 1);
      await new Promise((r) => setTimeout(r, 15));
      expect(await carrito.deshacer(usuario, producto)).toBe(false);
      await carrito.poner(usuario, producto, 4);
      await carrito.quitar(usuario, producto);
      await carrito.poner(usuario, producto, 9);
      expect(await carrito.deshacer(usuario, producto)).toBe(false);
    } finally {
      await cliente.del(clave, clave + ':deshacer:' + producto);
    }
  });
});
