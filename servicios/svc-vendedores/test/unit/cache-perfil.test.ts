import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import { AlmacenVendedoresMemoria } from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { CacheRedis } from '../../src/adaptadores/salida/redis/cache-redis';
import { ProveedorIdentidadSimulado } from '../../src/adaptadores/salida/terceros/proveedor-identidad-simulado';
import { crearEvento } from '../../src/dominio/eventos';
import type { CachePerfiles } from '../../src/dominio/puertos';
import { ServicioResenas } from '../../src/dominio/resenas';
import { clavePerfil, ServicioVendedores } from '../../src/dominio/vendedores';

class CacheMemoria implements CachePerfiles {
  readonly valores = new Map<string, unknown>();
  aciertos = 0;
  async obtener<T>(clave: string): Promise<T | null> {
    if (!this.valores.has(clave)) return null;
    this.aciertos++;
    return this.valores.get(clave) as T;
  }
  async guardar(clave: string, valor: unknown): Promise<void> {
    this.valores.set(clave, valor);
  }
  async invalidar(...claves: string[]): Promise<void> {
    claves.forEach((c) => this.valores.delete(c));
  }
}

function entorno() {
  const almacen = new AlmacenVendedoresMemoria(new ValidadorEventos());
  const cache = new CacheMemoria();
  const vendedores = new ServicioVendedores(
    almacen,
    new ProveedorIdentidadSimulado(0, () => 0),
    new CifradorAesGcm(randomUUID()),
    undefined,
    cache,
  );
  const resenas = new ServicioResenas(almacen, undefined, cache);
  return { cache, vendedores, resenas };
}

describe('Cache-aside del perfil (vendedor:perfil:{vendedorId}, ADR-TAC-VEN-03)', () => {
  it('cachea el perfil y lo invalida al registrar una reseña y al suspender', async () => {
    const { cache, vendedores, resenas } = entorno();
    const vendedorId = randomUUID();
    await vendedores.registrar(vendedorId, {
      nombre: 'Tienda',
      tipoDocumento: 'DNI',
      numeroDocumento: '12345678',
    });
    await vendedores.perfil(vendedorId);
    await vendedores.perfil(vendedorId);
    expect(cache.aciertos).toBe(1);
    expect(cache.valores.has(clavePerfil(vendedorId))).toBe(true);

    const comprador = randomUUID();
    const subpedidoId = randomUUID();
    await resenas.registrarEntrega(
      crearEvento(
        'EntregaConfirmada',
        'svc-logistica',
        {
          subpedidoId,
          pedidoId: randomUUID(),
          vendedorId,
          compradorId: comprador,
          entregadoEn: new Date().toISOString(),
          evidencia: { tipo: 'codigo', ref: '1234' },
        },
        'PED-1',
      ),
    );
    await resenas.registrar(comprador, { subpedidoId, calificacion: 5 });
    expect(cache.valores.has(clavePerfil(vendedorId))).toBe(false);
    expect((await vendedores.perfil(vendedorId)).reputacion).toEqual({ promedio: 5, cantidad: 1 });

    await vendedores.suspender(vendedorId, 'Fraude');
    expect(cache.valores.has(clavePerfil(vendedorId))).toBe(false);
    expect((await vendedores.perfil(vendedorId)).estado).toBe('SUSPENDIDO');
  });

  it('el adaptador Redis nunca lanza y devuelve null si Redis falla', async () => {
    const caido = {
      get: vi.fn().mockRejectedValue(new Error('caído')),
      set: vi.fn().mockRejectedValue(new Error('caído')),
      del: vi.fn().mockRejectedValue(new Error('caído')),
    };
    const cache = new CacheRedis(caido as never);
    expect(await cache.obtener('vendedor:perfil:1')).toBeNull();
    await expect(cache.guardar('vendedor:perfil:1', {}, 60)).resolves.toBeUndefined();
    await expect(cache.invalidar('vendedor:perfil:1')).resolves.toBeUndefined();

    const datos = new Map<string, string>();
    const ok = new CacheRedis({
      get: async (k: string) => datos.get(k) ?? null,
      set: async (k: string, v: string) => {
        datos.set(k, v);
        return 'OK';
      },
      del: async (...ks: string[]) => ks.length,
    } as never);
    await ok.guardar('k', { a: 1 }, 60);
    expect(await ok.obtener('k')).toEqual({ a: 1 });
    await ok.invalidar();
  });

  it('si Redis no responde en 50 ms, devuelve null y el perfil se lee de la base', async () => {
    const lento = {
      get: () => new Promise<string | null>(() => undefined), // nunca responde
      set: () => new Promise<'OK'>(() => undefined),
      del: () => new Promise<number>(() => undefined),
    };
    const cache = new CacheRedis(lento as never); // timeout por defecto: 50 ms
    const inicio = Date.now();
    expect(await cache.obtener('vendedor:perfil:1')).toBeNull();
    expect(Date.now() - inicio).toBeLessThan(500);

    const almacen = new AlmacenVendedoresMemoria(new ValidadorEventos());
    const vendedores = new ServicioVendedores(
      almacen,
      new ProveedorIdentidadSimulado(0, () => 0),
      new CifradorAesGcm(randomUUID()),
      undefined,
      cache,
    );
    const id = randomUUID();
    await vendedores.registrar(id, {
      nombre: 'Tienda',
      tipoDocumento: 'DNI',
      numeroDocumento: '12345678',
    });
    expect((await vendedores.perfil(id)).nombre).toBe('Tienda');
  });
});
