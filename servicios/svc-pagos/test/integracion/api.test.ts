import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { crearApp } from '../../src/app';
import { firmarCuerpo } from '../../src/dominio/firma-webhook';
import { crearEntorno, cuerpoCobro, PEDIDO, SUB_A } from '../utilidades';

const SECRETO = 'prueba'; // solo pruebas; en ejecución viene de PASARELA_SECRETO_WEBHOOK

function crear() {
  const entorno = crearEntorno();
  const app = crearApp({
    uow: entorno.almacen,
    iniciarCobro: entorno.casos.iniciarCobro,
    confirmarPago: entorno.casos.confirmarPago,
    secretoWebhook: SECRETO,
  });
  return { ...entorno, app };
}

describe('API de svc-pagos', () => {
  it('GET /salud y GET /metricas responden', async () => {
    const { app } = crear();
    expect((await request(app).get('/salud')).body).toEqual({ estado: 'ok' });
    await request(app).get('/salud');
    const metricas = await request(app).get('/metricas');
    expect(metricas.text).toContain('pagos_webhooks_rechazados_total');
  });

  it('POST /v1/cobros: 201 la primera vez, 200 al repetir, 409 con otro contenido, 400 inválido', async () => {
    const { app } = crear();
    const primera = await request(app)
      .post('/v1/cobros')
      .set('Idempotency-Key', PEDIDO)
      .send(cuerpoCobro());
    expect(primera.status).toBe(201);
    expect(primera.body).toMatchObject({ estado: 'pendiente' });
    expect(primera.body.urlPago).toContain('sim-');

    const repetida = await request(app)
      .post('/v1/cobros')
      .set('Idempotency-Key', PEDIDO)
      .send(cuerpoCobro());
    expect(repetida.status).toBe(200);
    expect(repetida.body.cobroId).toBe(primera.body.cobroId);

    const otra = await request(app)
      .post('/v1/cobros')
      .set('Idempotency-Key', PEDIDO)
      .send({ ...cuerpoCobro(), compradorId: undefined });
    expect(otra.status).toBe(409);

    const sinClave = await request(app).post('/v1/cobros').send(cuerpoCobro());
    expect(sinClave.status).toBe(400);
    const malJson = await request(app)
      .post('/v1/cobros')
      .set('Idempotency-Key', 'x')
      .set('content-type', 'application/json')
      .send('{');
    expect(malJson.status).toBe(400);

    const consulta = await request(app).get(`/v1/cobros/${primera.body.cobroId}`);
    expect(consulta.body).toMatchObject({ pedidoId: PEDIDO, monto: '150.00' });
    expect((await request(app).get('/v1/cobros/no-existe')).status).toBe(404);
  });

  it('webhook: rechaza firmas inválidas y confirma el pago con una firma válida', async () => {
    const { app, almacen } = crear();
    await request(app).post('/v1/cobros').set('Idempotency-Key', PEDIDO).send(cuerpoCobro());
    const cuerpo = JSON.stringify({ referencia: `sim-${PEDIDO}` });

    const falsa = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('content-type', 'application/json')
      .set('X-Firma', '00'.repeat(32))
      .send(cuerpo);
    expect(falsa.status).toBe(401);
    expect(almacen.outbox).toHaveLength(0);

    const valida = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('content-type', 'application/json')
      .set('X-Firma', firmarCuerpo(cuerpo, SECRETO))
      .send(cuerpo);
    expect(valida.status).toBe(200);
    expect(valida.body).toEqual({ estado: 'confirmado' });
    expect(almacen.eventosDeTipo('PagoConfirmado')).toHaveLength(1);

    const sinReferencia = JSON.stringify({});
    const r400 = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('X-Firma', firmarCuerpo(sinReferencia, SECRETO))
      .send(sinReferencia);
    expect(r400.status).toBe(400);
    const noJson = 'no-json';
    const r400b = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('X-Firma', firmarCuerpo(noJson, SECRETO))
      .send(noJson);
    expect(r400b.status).toBe(400);

    const retencion = await request(app).get(`/v1/retenciones/${SUB_A}`);
    expect(retencion.body).toMatchObject({ estado: 'RETENIDA', monto: '100.00' });
    expect((await request(app).get('/v1/retenciones/x')).status).toBe(404);
    expect((await request(app).get('/v1/compensaciones?estado=PENDIENTE')).body).toEqual({
      items: [],
    });
  });

  it('responde 500 ante un error inesperado', async () => {
    const { app, almacen } = crear();
    almacen.ejecutar = () => Promise.reject(new Error('base caída'));
    const res = await request(app).get('/v1/compensaciones');
    expect(res.status).toBe(500);
  });
});
