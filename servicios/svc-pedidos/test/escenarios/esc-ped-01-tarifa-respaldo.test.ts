import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ClienteLogistica } from '../../src/adaptadores/salida/rest/clientes-rest';
import { crearApp } from '../../src/app';
import { Checkout } from '../../src/dominio/casos-uso/checkout';
import { cotizacionRespaldo } from '../../src/observabilidad/metricas';
import { COMPRADOR, SOLICITUD, crearEntorno } from '../dobles';

// ESC-PED-01 (Disponibilidad) · ADR-TAC-PED-01: tiempo de espera de 800 ms y tarifa de respaldo
// por distrito. Estímulo: el cotizador de Logística no responde durante el checkout.
// Medida: 0 checkouts bloqueados por la falla.

const TARIFAS = { Miraflores: '10.00', Surco: '12.00' };

// Logística «colgada»: nunca responde; solo termina cuando vence el AbortSignal del cliente
const logisticaColgada = ((_url: string, init?: RequestInit) =>
  new Promise((_ok, mal) => {
    init?.signal?.addEventListener('abort', () => mal(init.signal?.reason));
  })) as unknown as typeof fetch;

const logisticaCaida = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;

async function respaldosPorMotivo(motivo: string): Promise<number> {
  const { values } = await cotizacionRespaldo.get();
  return values.find((v) => v.labels.motivo === motivo)?.value ?? 0;
}

function entornoSinLogistica(fetchFn: typeof fetch, timeoutMs = 800) {
  const e = crearEntorno();
  const checkout = new Checkout({
    catalogo: e.catalogo,
    cotizador: new ClienteLogistica('http://svc-logistica', TARIFAS, '15.00', timeoutMs, fetchFn),
    cobros: e.cobros,
    carritos: e.carritos,
    pedidos: e.almacen,
    uow: e.almacen,
    distritoOrigen: 'Miraflores',
  });
  const app = crearApp({ carrito: e.carrito, checkout, saga: e.saga, pedidos: e.almacen });
  return { ...e, checkout, app };
}

describe('ESC-PED-01: el cotizador de envíos no responde durante el checkout', () => {
  it('corta la espera a los 800 ms y usa la tarifa de respaldo del distrito', async () => {
    const antes = await respaldosPorMotivo('tiempo_agotado');
    const cliente = new ClienteLogistica(
      'http://svc-logistica',
      TARIFAS,
      '15.00',
      800,
      logisticaColgada,
    );
    const inicio = Date.now();
    const cotizacion = await cliente.cotizar('Miraflores', 'Surco', []);
    const ms = Date.now() - inicio;
    expect(cotizacion).toEqual({ costoCentimos: 1200, plazoDias: 5, tarifaRespaldo: true });
    expect(ms).toBeGreaterThanOrEqual(750);
    expect(ms).toBeLessThan(1500); // no espera indefinidamente
    expect(await respaldosPorMotivo('tiempo_agotado')).toBe(antes + 1);
  });

  it('un distrito sin tarifa configurada usa la tarifa por defecto', async () => {
    const cliente = new ClienteLogistica('http://x', TARIFAS, '15.00', 50, logisticaCaida);
    expect((await cliente.cotizar('Miraflores', 'Ate', [])).costoCentimos).toBe(1500);
  });

  it('0 checkouts bloqueados: 20 de 20 se completan con Logística caída', async () => {
    const { app: a, cobros } = entornoSinLogistica(logisticaCaida);
    const respuestas = [];
    for (let i = 0; i < 20; i++) {
      respuestas.push(
        await request(a)
          .post('/v1/pedidos')
          .set('X-Usuario-Id', COMPRADOR)
          .set('X-Rol', 'comprador')
          .set('Idempotency-Key', `respaldo-${i}`)
          .send({
            direccionEntrega: SOLICITUD.direccionEntrega,
            contacto: SOLICITUD.contacto,
            items: SOLICITUD.items,
          }),
      );
    }
    expect(respuestas.map((r) => r.status)).toEqual(Array(20).fill(201));
    expect(cobros.solicitudes).toHaveLength(20);
    const { pedido } = respuestas[0].body as {
      pedido: { envio: string; subpedidos: { envio: string; tarifaRespaldo: boolean }[] };
    };
    // 2 subpedidos (2 vendedores) x tarifa de Miraflores 10.00
    expect(pedido.envio).toBe('20.00');
    expect(pedido.subpedidos.every((s) => s.tarifaRespaldo && s.envio === '10.00')).toBe(true);
  });

  it('con Logística disponible el subpedido no queda marcado', async () => {
    const ok = (async () =>
      new Response(JSON.stringify({ costo: '8.50', plazoDias: 2 }), {
        status: 200,
      })) as unknown as typeof fetch;
    const { checkout } = entornoSinLogistica(ok);
    const { pedido } = await checkout.ejecutar(SOLICITUD);
    expect(pedido.subpedidos.every((s) => s.tarifaRespaldo === false)).toBe(true);
    expect(pedido.envioCentimos).toBe(1700);
  });
});
