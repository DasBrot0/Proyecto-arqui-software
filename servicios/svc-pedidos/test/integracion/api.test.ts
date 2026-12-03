import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { crearApp } from '../../src/app';
import { COMPRADOR, OTRO, PROD_1, SOLICITUD, crearEntorno } from '../dobles';

function app() {
  const e = crearEntorno();
  return {
    ...e,
    app: crearApp({ carrito: e.carrito, checkout: e.checkout, saga: e.saga, pedidos: e.almacen }),
  };
}

const cuerpo = {
  direccionEntrega: SOLICITUD.direccionEntrega,
  contacto: SOLICITUD.contacto,
  items: SOLICITUD.items,
};

describe('API de svc-pedidos', () => {
  it('GET /salud y /metricas', async () => {
    const { app: a } = app();
    expect((await request(a).get('/salud')).body).toEqual({ estado: 'ok' });
    expect((await request(a).get('/metricas')).text).toContain('http_solicitudes_total');
  });

  it('exige la identidad del usuario', async () => {
    const { app: a } = app();
    expect((await request(a).get('/v1/carrito')).status).toBe(401);
  });

  it('exige el rol adecuado para gestionar subpedidos', async () => {
    const { app: a } = app();
    expect(
      (
        await request(a)
          .get('/v1/vendedor/subpedidos')
          .set('X-Usuario-Id', COMPRADOR)
          .set('X-Rol', 'comprador')
      ).status,
    ).toBe(403);
  });

  it('gestiona el carrito', async () => {
    const { app: a } = app();
    const put = await request(a)
      .put('/v1/carrito')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador')
      .send({ productoId: PROD_1, cantidad: 2 });
    expect(put.status).toBe(204);
    const ver = await request(a)
      .get('/v1/carrito')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador');
    expect(ver.body.grupos[0].subtotal).toBe('119.80');
    expect(ver.body.grupos[0].items[0]).toMatchObject({ productoId: PROD_1, precio: '59.90' });
    expect(
      (
        await request(a)
          .put('/v1/carrito/items/x')
          .set('X-Usuario-Id', COMPRADOR)
          .set('X-Rol', 'comprador')
          .send({ cantidad: 1 })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(a)
          .delete(`/v1/carrito/items/${PROD_1}`)
          .set('X-Usuario-Id', COMPRADOR)
          .set('X-Rol', 'comprador')
      ).status,
    ).toBe(204);
    expect(
      (
        await request(a)
          .delete('/v1/carrito')
          .set('X-Usuario-Id', COMPRADOR)
          .set('X-Rol', 'comprador')
      ).status,
    ).toBe(204);
  });

  it('checkout idempotente, consulta y cancelación con control de propiedad', async () => {
    const { app: a } = app();
    const primero = await request(a)
      .post('/v1/pedidos')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador')
      .set('Idempotency-Key', 'k1')
      .send(cuerpo);
    expect(primero.status).toBe(201);
    expect(primero.body.pedido).toMatchObject({ estado: 'pendiente_pago', total: '264.80' });
    const id = primero.body.pedido.pedidoId;

    const repetido = await request(a)
      .post('/v1/pedidos')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador')
      .set('Idempotency-Key', 'k1')
      .send(cuerpo);
    expect(repetido.status).toBe(200);
    expect(repetido.body.pedido.pedidoId).toBe(id);

    expect(
      (await request(a).get('/v1/pedidos').set('X-Usuario-Id', COMPRADOR).set('X-Rol', 'comprador'))
        .body.items,
    ).toHaveLength(1);
    expect(
      (
        await request(a)
          .get(`/v1/pedidos/${id}`)
          .set('X-Usuario-Id', COMPRADOR)
          .set('X-Rol', 'comprador')
      ).status,
    ).toBe(200);
    expect(
      (
        await request(a)
          .get(`/v1/pedidos/${id}`)
          .set('X-Usuario-Id', OTRO)
          .set('X-Rol', 'comprador')
      ).status,
    ).toBe(404);
    expect(
      (
        await request(a)
          .get('/v1/pedidos/no-uuid')
          .set('X-Usuario-Id', OTRO)
          .set('X-Rol', 'comprador')
      ).status,
    ).toBe(404);

    const contacto = await request(a).get(`/v1/interno/pedidos/${id}/contacto`);
    expect(contacto.body).toMatchObject({
      compradorId: COMPRADOR,
      correo: 'comprador@example.com',
    });
    expect((await request(a).get('/v1/interno/pedidos/x/contacto')).status).toBe(400);

    const cancelar = await request(a)
      .post(`/v1/pedidos/${id}/cancelacion`)
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador');
    expect(cancelar.status).toBe(202);
    const otraVez = await request(a)
      .post(`/v1/pedidos/${id}/cancelacion`)
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador');
    expect(otraVez.status).toBe(409);
  });

  it('responde 409 ante un precio manipulado y 503 si Pagos no responde', async () => {
    const { app: a, cobros } = app();
    const manipulado = await request(a)
      .post('/v1/pedidos')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador')
      .set('Idempotency-Key', 'k2')
      .send({ ...cuerpo, items: [{ productoId: PROD_1, cantidad: 1, precio: '0.10' }] });
    expect(manipulado.status).toBe(409);
    cobros.fallar = true;
    const caido = await request(a)
      .post('/v1/pedidos')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador')
      .set('Idempotency-Key', 'k3')
      .send(cuerpo);
    expect(caido.status).toBe(503);
    const sinClave = await request(a)
      .post('/v1/pedidos')
      .set('X-Usuario-Id', COMPRADOR)
      .set('X-Rol', 'comprador')
      .send(cuerpo);
    expect(sinClave.status).toBe(400);
  });

  it('el vendedor ve y marca sus subpedidos', async () => {
    const { app: a, checkout, saga } = app();
    const { pedido } = await checkout.ejecutar(SOLICITUD);
    const sp = pedido.subpedidos[0];
    const lista = await request(a)
      .get('/v1/vendedor/subpedidos')
      .set('X-Usuario-Id', sp.vendedorId)
      .set('X-Rol', 'vendedor');
    expect(lista.body.items).toHaveLength(1);
    // Aún no pagado: la transición no está permitida
    const temprano = await request(a)
      .post(`/v1/vendedor/subpedidos/${sp.id}/listo`)
      .set('X-Usuario-Id', sp.vendedorId)
      .set('X-Rol', 'vendedor');
    expect(temprano.status).toBe(409);
    expect(saga).toBeDefined();
    const ajeno = await request(a)
      .post(`/v1/vendedor/subpedidos/${sp.id}/listo`)
      .set('X-Usuario-Id', OTRO)
      .set('X-Rol', 'vendedor');
    expect(ajeno.status).toBe(404);
  });
});
