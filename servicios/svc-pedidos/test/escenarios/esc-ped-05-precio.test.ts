import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crearApp } from '../../src/app';
import { precioNoCoincide } from '../../src/observabilidad/metricas';
import { COMPRADOR, PROD_1, PROD_3, SOLICITUD, crearEntorno } from '../dobles';

// ESC-PED-05 (Seguridad) · ADR-TAC-PED-05: verificar integridad de mensajes. Estímulo: un
// comprador modifica el precio en la solicitud de checkout. Medida: 0 pedidos confirmados con un
// precio distinto al vigente.

function entorno() {
  const e = crearEntorno();
  return {
    ...e,
    app: crearApp({ carrito: e.carrito, checkout: e.checkout, saga: e.saga, pedidos: e.almacen }),
  };
}

function checkout(a: ReturnType<typeof entorno>['app'], clave: string, items: unknown[]) {
  return request(a)
    .post('/v1/pedidos')
    .set('X-Usuario-Id', COMPRADOR)
    .set('X-Rol', 'comprador')
    .set('Idempotency-Key', clave)
    .send({ direccionEntrega: SOLICITUD.direccionEntrega, contacto: SOLICITUD.contacto, items });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ESC-PED-05: precio manipulado en el checkout', () => {
  it('responde 409 con los precios vigentes, registra precio_no_coincide y no crea nada', async () => {
    const { app: a, cobros } = entorno();
    const consola = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const antes = (await precioNoCoincide.get()).values[0]?.value ?? 0;

    const r = await checkout(a, 'manipulado', [
      { productoId: PROD_1, cantidad: 1, precio: '0.10' },
      { productoId: PROD_3, cantidad: 1, precio: '120.00' },
    ]);

    expect(r.status).toBe(409);
    expect(r.body.preciosVigentes).toEqual([
      { productoId: PROD_1, precioEnviado: '0.10', precioVigente: '59.90' },
    ]);
    // 0 pedidos y 0 cobros con el precio manipulado
    expect(cobros.solicitudes).toHaveLength(0);
    const mios = await request(a)
      .get('/v1/pedidos')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador');
    expect(mios.body.items).toHaveLength(0);
    // Registro del intento (en AWS: CloudWatch Logs) y métrica Prometheus
    const lineas = consola.mock.calls.map((c) => JSON.parse(String(c[0])) as unknown);
    expect(lineas).toContainEqual(
      expect.objectContaining({ evento: 'precio_no_coincide', compradorId: COMPRADOR }),
    );
    expect((await precioNoCoincide.get()).values[0]?.value).toBe(antes + 1);
  });

  it('el cobro se arma con el precio del Catálogo aunque el cliente no envíe precio', async () => {
    const { app: a, cobros } = entorno();
    const r = await checkout(a, 'sin-precio', [{ productoId: PROD_1, cantidad: 2 }]);
    expect(r.status).toBe(201);
    expect(r.body.pedido.subpedidos[0].items[0].precioUnitario).toBe('59.90');
    expect(cobros.solicitudes[0].montoCentimos).toBe(2 * 5990 + 1250);
  });

  it('un precio igual al vigente se acepta', async () => {
    const { app: a } = entorno();
    const r = await checkout(a, 'correcto', [{ productoId: PROD_1, cantidad: 1, precio: '59.90' }]);
    expect(r.status).toBe(201);
  });
});
