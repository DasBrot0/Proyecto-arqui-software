import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  CacheResultadosMemoria,
  CacheResultadosRedis,
} from '../../src/adaptadores/salida/cache/cache-resultados';
import { IndiceMemoria } from '../../src/adaptadores/salida/memoria/indice-memoria';
import { IndiceConInterruptor } from '../../src/adaptadores/salida/opensearch/indice-con-interruptor';
import { ClienteBusquedaBasica } from '../../src/adaptadores/salida/rest/cliente-busqueda-basica';
import { crearApp } from '../../src/app';
import {
  interpretarConsulta,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from '../../src/dominio/busqueda';
import type { BusquedaRespaldo, IndiceProductos } from '../../src/dominio/puertos';

// ESC-CAT-01, degradación en cascada (docs/busqueda/README.md):
// OpenSearch → copia en caché → búsqueda básica (svc-catalogo) → 503 (navegación por categorías)

const CHOMPA: DocumentoProducto = {
  productoId: '11111111-1111-4111-8111-111111111111',
  vendedorId: '44444444-4444-4444-8444-444444444444',
  categoriaId: null,
  titulo: 'Chompa de alpaca',
  descripcion: 'Tejida a mano',
  precio: 59.9,
  estado: 'disponible',
  unidadesVendidas: 0,
  version: 1,
};

// Índice que se puede «apagar» a mitad de la prueba, detrás del interruptor real
function indiceApagable() {
  const memoria = new IndiceMemoria();
  memoria.documentos.set(CHOMPA.productoId, CHOMPA);
  let caido = false;
  const base = {
    buscar: (c: Parameters<IndiceProductos['buscar']>[0]) =>
      caido ? Promise.reject(new Error('OpenSearch caído')) : memoria.buscar(c),
  } as IndiceProductos;
  return { indice: new IndiceConInterruptor(base), apagar: () => (caido = true) };
}

const respaldoCon = (resultado: Partial<ResultadoBusqueda>): BusquedaRespaldo => ({
  buscar: vi.fn(async () => ({
    total: 1,
    pagina: 1,
    items: [CHOMPA],
    conteoPorCategoria: {},
    ...resultado,
  })),
});

describe('Degradación en cascada de la búsqueda', () => {
  it('con OpenSearch arriba responde modo completo', async () => {
    const { indice } = indiceApagable();
    const res = await request(crearApp({ indice })).get('/v1/busqueda?q=chompa');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ modo: 'completo', total: 1 });
    expect(res.body.reintentarEn).toBeUndefined();
  });

  it('nivel 2: si OpenSearch cae, la misma búsqueda sale de la última copia buena', async () => {
    const { indice, apagar } = indiceApagable();
    const respaldo = respaldoCon({});
    const app = crearApp({ indice, respaldo });
    await request(app).get('/v1/busqueda?q=Chompa');
    apagar();
    // Mismo texto con otra capitalización y espacios: comparte la copia
    const res = await request(app).get('/v1/busqueda?q=chompa%20');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ modo: 'cache', total: 1, reintentarEn: 30 });
    expect(new Date(res.body.copiaDe).getTime()).toBeLessThanOrEqual(Date.now());
    expect(respaldo.buscar).not.toHaveBeenCalled();
  });

  it('nivel 3: sin copia, responde la búsqueda básica sin conteo por categoría', async () => {
    const { indice, apagar } = indiceApagable();
    const respaldo = respaldoCon({ conteoPorCategoria: { x: 9 } });
    const app = crearApp({ indice, respaldo });
    apagar();
    const res = await request(app).get('/v1/busqueda?q=alpaca&orden=precio_asc');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ modo: 'basico', total: 1, reintentarEn: 30 });
    expect(res.body.conteoPorCategoria).toEqual({});
    expect(respaldo.buscar).toHaveBeenCalledWith(
      expect.objectContaining({ texto: 'alpaca', orden: 'precio_asc' }),
    );
    const metricas = await request(app).get('/metricas');
    expect(metricas.text).toMatch(/busqueda_degradada_total\{nivel="basico"/);
  });

  it('nivel 4: si el respaldo también falla, 503 con Retry-After como antes', async () => {
    const { indice, apagar } = indiceApagable();
    const respaldo: BusquedaRespaldo = { buscar: vi.fn().mockRejectedValue(new Error('caído')) };
    const app = crearApp({ indice, respaldo });
    apagar();
    const res = await request(app).get('/v1/busqueda?q=alpaca');
    expect(res.status).toBe(503);
    expect(res.body.modo).toBe('degradado');
    expect(res.headers['retry-after']).toBe('30');
    expect((await request(app).get('/metricas')).text).toMatch(
      /busqueda_degradada_total\{nivel="sin_respaldo"/,
    );
  });

  it('los errores que no son de disponibilidad no activan la cascada', async () => {
    const respaldo = respaldoCon({});
    const roto = {
      buscar: vi.fn().mockRejectedValue(new Error('bug')),
    } as unknown as IndiceProductos;
    const res = await request(crearApp({ indice: roto, respaldo })).get('/v1/busqueda?q=x');
    expect(res.status).toBe(500);
    expect(respaldo.buscar).not.toHaveBeenCalled();
  });
});

describe('Caché de resultados (nivel 2)', () => {
  const resultado: ResultadoBusqueda = { total: 0, pagina: 1, items: [], conteoPorCategoria: {} };

  it('en memoria: vence con el TTL y descarta la más antigua al llenarse', async () => {
    let ahora = 1_000_000;
    const cache = new CacheResultadosMemoria(60, 2, () => ahora);
    await cache.guardar('a', resultado);
    await cache.guardar('b', resultado);
    await cache.guardar('c', resultado);
    expect(await cache.obtener('a')).toBeNull();
    expect(await cache.obtener('b')).not.toBeNull();
    ahora += 61_000;
    expect(await cache.obtener('b')).toBeNull();
  });

  it('en Redis: guarda con TTL y nunca lanza si Redis falla', async () => {
    const guardado = new Map<string, string>();
    const redis = {
      get: vi.fn(async (k: string) => guardado.get(k) ?? null),
      set: vi.fn(async (k: string, v: string) => {
        guardado.set(k, v);
        return 'OK' as const;
      }),
    };
    const cache = new CacheResultadosRedis(redis as never, 1800);
    await cache.guardar('consulta', resultado);
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^busq:resultado:[0-9a-f]{32}$/),
      expect.any(String),
      'EX',
      1800,
    );
    expect((await cache.obtener('consulta'))?.resultado).toEqual(resultado);

    const caido = {
      get: vi.fn().mockRejectedValue(new Error('sin Redis')),
      set: vi.fn().mockRejectedValue(new Error('sin Redis')),
    };
    const sinRedis = new CacheResultadosRedis(caido as never);
    await expect(sinRedis.guardar('x', resultado)).resolves.toBeUndefined();
    await expect(sinRedis.obtener('x')).resolves.toBeNull();
  });
});

describe('Cliente de la búsqueda básica (nivel 3)', () => {
  it('envía la consulta a svc-catalogo y convierte los productos', async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({
        total: 1,
        pagina: 2,
        items: [{ ...CHOMPA, precio: '59.90', visible: true }],
      }),
    );
    const cliente = new ClienteBusquedaBasica('http://catalogo', {}, fetchFn as never);
    const consulta = interpretarConsulta({
      q: 'chompa',
      categoria: '55555555-5555-4555-8555-555555555555',
      precioMax: '100',
      soloConStock: 'true',
      pagina: '2',
    });
    const res = await cliente.buscar(consulta);
    const url = new URL(String(fetchFn.mock.calls[0][0]));
    expect(url.pathname).toBe('/v1/interno/busqueda-basica');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'chompa',
      orden: 'relevancia',
      pagina: '2',
      limite: '24',
      categoria: '55555555-5555-4555-8555-555555555555',
      precioMax: '100',
      soloConStock: 'true',
    });
    expect(res.items[0]).toEqual(CHOMPA);
  });

  it('abre su propio interruptor si svc-catalogo falla, para no sumar esperas', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 503 }));
    const cliente = new ClienteBusquedaBasica(
      'http://catalogo',
      { volumenMinimo: 3 },
      fetchFn as never,
    );
    const consulta = interpretarConsulta({ q: 'x' });
    for (let i = 0; i < 3; i++) await expect(cliente.buscar(consulta)).rejects.toThrow();
    expect(cliente.abierto).toBe(true);
    await expect(cliente.buscar(consulta)).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
});
