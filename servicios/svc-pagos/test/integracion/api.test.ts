import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { crearApp } from '../../src/app';
import { firmarXSignature } from '../../src/adaptadores/salida/pasarela/x-signature';
import { PasarelaSimulada } from '../../src/adaptadores/salida/pasarela/pasarela-simulada';
import { crearCasosUso } from '../../src/composicion';
import { crearEntorno, cuerpoCobro, PEDIDO, SUB_A } from '../utilidades';

const SECRETO = 'prueba'; // solo pruebas; en ejecución viene de PASARELA_SECRETO_WEBHOOK

function crear() {
  const base = crearEntorno();
  const pasarela = new PasarelaSimulada({ resultado: 'aprobado', secretoWebhook: SECRETO });
  const casos = crearCasosUso(base.almacen, pasarela, {
    tasaComisionPorDefecto: 0.1,
    diasPeriodoReclamo: 7,
    maxIntentosCompensacion: 3,
  });
  const app = crearApp({
    uow: base.almacen,
    iniciarCobro: casos.iniciarCobro,
    confirmarPago: casos.confirmarPago,
  });
  return { almacen: base.almacen, pasarela, casos, app };
}

const ahoraS = () => Math.floor(Date.now() / 1000);
const firmar = (referencia: string, ts = ahoraS()) =>
  firmarXSignature(referencia, 'req-1', ts, SECRETO);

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
      .set('x-request-id', 'req-1')
      .set('x-signature', `ts=${ahoraS()},v1=${'00'.repeat(32)}`)
      .send(cuerpo);
    expect(falsa.status).toBe(401);
    expect(falsa.body).toMatchObject({ motivo: 'firma_invalida' });
    const sinFirma = await request(app).post('/v1/webhooks/pasarela').send(cuerpo);
    expect(sinFirma.status).toBe(401);

    // Reenvío de un webhook auténtico capturado hace 10 min: fuera de la ventana de 5 min
    const viejo = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('content-type', 'application/json')
      .set('x-request-id', 'req-1')
      .set('x-signature', firmar(`sim-${PEDIDO}`, ahoraS() - 600))
      .send(cuerpo);
    expect(viejo.status).toBe(401);
    expect(viejo.body).toMatchObject({ motivo: 'fuera_de_ventana' });
    expect(almacen.outbox).toHaveLength(0);
    const metricas = await request(app).get('/metricas');
    expect(metricas.text).toMatch(
      /pagos_webhooks_rechazados_total\{motivo="fuera_de_ventana"[^}]*\} [1-9]/,
    );

    const valida = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('content-type', 'application/json')
      .set('x-request-id', 'req-1')
      .set('x-signature', firmar(`sim-${PEDIDO}`))
      .send(cuerpo);
    expect(valida.status).toBe(200);
    expect(valida.body).toEqual({ estado: 'confirmado' });
    expect(almacen.eventosDeTipo('PagoConfirmado')).toHaveLength(1);

    const sinReferencia = JSON.stringify({});
    const r400 = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('x-signature', firmar(''))
      .send(sinReferencia);
    expect(r400.status).toBe(400);
    const noJson = 'no-json';
    const r400b = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('x-signature', firmar('x'))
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
