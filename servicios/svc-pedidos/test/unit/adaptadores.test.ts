import { describe, expect, it, vi } from 'vitest';
import { CarritoRedis, PREFIJO_CARRITO } from '../../src/adaptadores/salida/redis/carrito-redis';
import {
  ClienteCatalogo,
  ClienteLogistica,
  ClientePagos,
} from '../../src/adaptadores/salida/rest/clientes-rest';
import { tarifasRespaldo } from '../../src/config';
import { COMPRADOR, PROD_1 } from '../dobles';

function respuesta(cuerpo: unknown, status = 200) {
  return new Response(JSON.stringify(cuerpo), { status });
}

describe('CarritoRedis', () => {
  it('guarda el carrito como hash con prefijo ped:', async () => {
    const hash: Record<string, string> = {};
    const redis = {
      hgetall: vi.fn(async () => hash),
      eval: vi.fn(
        async (_script: string, _numClaves: number, _k: string, campo: string, valor: number) => {
          hash[campo] = String(valor);
          return 1;
        },
      ),
      hdel: vi.fn(async () => 1),
      del: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
    };
    const carrito = new CarritoRedis(redis as never);
    await carrito.poner(COMPRADOR, PROD_1, 3);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      PREFIJO_CARRITO + COMPRADOR,
      PROD_1,
      3,
      50,
      2592000,
    );
    expect(await carrito.obtener(COMPRADOR)).toEqual([{ productoId: PROD_1, cantidad: 3 }]);
    await carrito.quitar(COMPRADOR, PROD_1);
    await carrito.vaciar(COMPRADOR);
    expect(redis.del).toHaveBeenCalledWith(PREFIJO_CARRITO + COMPRADOR);
  });
});

describe('clientes REST', () => {
  it('ClienteCatalogo consulta la API de precio y stock', async () => {
    const fetchFn = vi.fn(async () => respuesta({ items: [{ productoId: PROD_1 }] }));
    const items = await new ClienteCatalogo('http://cat', 100, fetchFn as never).consultar([
      PROD_1,
    ]);
    expect(items).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledWith(
      'http://cat/v1/precios-stock/consultas',
      expect.anything(),
    );
  });

  it('ClienteLogistica usa la cotización y, si falla, la tarifa de respaldo del distrito', async () => {
    const ok = vi.fn(async () => respuesta({ costo: '12.50', moneda: 'PEN', plazoDias: 2 }));
    expect(
      await new ClienteLogistica('http://log', {}, '15.00', 100, ok as never).cotizar(
        'Lima',
        'Surco',
        [],
      ),
    ).toEqual({ costoCentimos: 1250, plazoDias: 2, tarifaRespaldo: false });
    const caido = vi.fn(async () => respuesta({}, 503));
    const cliente = new ClienteLogistica(
      'http://log',
      { Surco: '9.90' },
      '15.00',
      100,
      caido as never,
    );
    expect(await cliente.cotizar('Lima', 'Surco', [])).toEqual({
      costoCentimos: 990,
      plazoDias: 5,
      tarifaRespaldo: true,
    });
    expect((await cliente.cotizar('Lima', 'Ate', [])).costoCentimos).toBe(1500);
  });

  it('ClientePagos envía la Idempotency-Key y los montos como cadena', async () => {
    const fetchFn = vi.fn(async (_url: string, _init: RequestInit) =>
      respuesta({ cobroId: 'x', estado: 'pendiente' }, 201),
    );
    await new ClientePagos('http://pag', 100, fetchFn as never).iniciarCobro({
      pedidoId: 'p1',
      compradorId: COMPRADOR,
      montoCentimos: 26480,
      subpedidos: [{ subpedidoId: 's1', vendedorId: 'v1', montoCentimos: 1000, items: [] }],
    });
    const init = fetchFn.mock.calls[0][1];
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('p1');
    expect(JSON.parse(String(init.body))).toMatchObject({ monto: '264.80', moneda: 'PEN' });
  });

  it('lee las tarifas de respaldo de la configuración', () => {
    expect(tarifasRespaldo('Miraflores=10.00, Surco=12.00')).toEqual({
      Miraflores: '10.00',
      Surco: '12.00',
    });
    expect(tarifasRespaldo(undefined)).toEqual({});
  });
});
