import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { firmaValida, firmar, leerSecretos } from '../../src/api/webhooks';
import { crearApp } from '../../src/app';
import { entorno, subpedidoCreado } from '../unit/ayudas';

const SECRETO = randomUUID();

function crear() {
  const e = entorno();
  const app = crearApp({
    cotizacion: e.cotizacion,
    envios: e.envios,
    secretosWebhook: { 'courier-rapido': SECRETO },
  });
  return { ...e, app };
}

describe('API de svc-logistica', () => {
  it('GET /salud y /metricas', async () => {
    const { app } = crear();
    expect((await request(app).get('/salud')).body).toEqual({ estado: 'ok' });
    expect((await request(app).get('/metricas')).text).toContain('http_solicitudes_total');
  });

  it('POST /v1/cotizaciones cumple el contrato y valida la solicitud', async () => {
    const { app } = crear();
    const res = await request(app)
      .post('/v1/cotizaciones')
      .send({
        distritoOrigen: 'Miraflores',
        distritoDestino: 'Lince',
        items: [{ productoId: randomUUID(), cantidad: 1 }],
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ costo: '9.00', moneda: 'PEN', plazoDias: 3 });
    expect((await request(app).post('/v1/cotizaciones').send({ items: [] })).status).toBe(400);
    const sinCobertura = await request(app)
      .post('/v1/cotizaciones')
      .send({ distritoOrigen: 'Lince', distritoDestino: 'Cusco', items: [{ cantidad: 1 }] });
    expect(sinCobertura.status).toBe(422);
  });

  it('webhook firmado: 401 sin firma válida, 202 con firma y EntregaConfirmada al entregar', async () => {
    const { app, envios, almacen } = crear();
    await envios.cambiarModoIntegracion('courier-provincia', 'API');
    const evento = subpedidoCreado('Miraflores');
    const envio = (await envios.alCrearSubpedido(evento))!;
    const enviar = (cuerpo: object, firma?: string) => {
      const texto = JSON.stringify(cuerpo);
      return request(app)
        .post('/v1/webhooks/couriers/courier-rapido')
        .set('content-type', 'application/json')
        .set('X-Firma', firma ?? firmar(SECRETO, texto))
        .send(texto);
    };
    const cuerpo = {
      guia: envio.guia,
      estado: 'DELIVERED',
      fecha: '2026-11-20T10:00:00Z',
      evidencia: { tipo: 'foto', ref: 's3://x.jpg' },
    };
    expect((await enviar(cuerpo, 'abc')).status).toBe(401);
    expect((await enviar({ ...cuerpo, estado: 'PICKED_UP' })).status).toBe(202);
    expect((await enviar({ ...cuerpo, estado: 'IN_TRANSIT' })).status).toBe(202);
    const res = await enviar(cuerpo);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ resultado: 'aplicado' });
    expect(almacen.eventos.map((ev) => ev.tipo)).toEqual(['EntregaConfirmada']);
    const malo = await request(app)
      .post('/v1/webhooks/couriers/courier-rapido')
      .set('X-Firma', firmar(SECRETO, '{malo'))
      .set('content-type', 'application/json')
      .send('{malo');
    expect(malo.status).toBe(400);
    // Courier sin secreto configurado
    expect((await request(app).post('/v1/webhooks/couriers/courier-andino').send({})).status).toBe(
      401,
    );

    const seguimiento = await request(app)
      .get(`/v1/envios/${envio.subpedidoId}`)
      .set('X-Usuario-Id', evento.datos.compradorId as string);
    expect(seguimiento.body.estado).toBe('ENTREGADO');
    expect(seguimiento.body.direccionCifrada).toBeUndefined();
    expect(
      (await request(app).get(`/v1/envios/${envio.subpedidoId}`).set('X-Usuario-Id', randomUUID()))
        .status,
    ).toBe(404);
    expect((await request(app).get(`/v1/envios/${envio.subpedidoId}`)).status).toBe(401);
  });

  it('PATCH /v1/couriers/:id cambia el modo de integración (solo coordinador)', async () => {
    const { app } = crear();
    const usuario = randomUUID();
    const sinRol = await request(app)
      .patch('/v1/couriers/courier-provincia')
      .set('X-Usuario-Id', usuario)
      .send({ modoIntegracion: 'API' });
    expect(sinRol.status).toBe(403);
    const ok = await request(app)
      .patch('/v1/couriers/courier-provincia')
      .set('X-Usuario-Id', usuario)
      .set('X-Rol', 'coordinador')
      .send({ modoIntegracion: 'API' });
    expect(ok.body.modoIntegracion).toBe('API');
    const lista = await request(app)
      .get('/v1/couriers')
      .set('X-Usuario-Id', usuario)
      .set('X-Rol', 'coordinador');
    expect(lista.body.items).toHaveLength(3);
  });

  it('utilidades de firma y secretos', () => {
    expect(leerSecretos('a=1,b=x=y, ,c')).toEqual({ a: '1', b: 'x=y' });
    const cuerpo = Buffer.from('{}');
    expect(firmaValida('s', cuerpo, `sha256=${firmar('s', cuerpo)}`)).toBe(true);
    expect(firmaValida(undefined, cuerpo, 'x')).toBe(false);
  });
});
