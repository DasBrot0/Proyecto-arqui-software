import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { crearApp } from '../../src/app';
import { PasarelaSimulada } from '../../src/adaptadores/salida/pasarela/pasarela-simulada';
import { crearCasosUso } from '../../src/composicion';
import { COMPRADOR, crearEntorno, cuerpoCobro, PEDIDO } from '../utilidades';

const OPERACIONES = { 'X-Rol': 'operaciones' };
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

function crearConPasarelaLenta(resultado: 'aprobado' | 'pendiente' = 'aprobado') {
  const { almacen } = crearEntorno();
  const pasarela = new PasarelaSimulada({
    resultado,
    secretoWebhook: 'prueba',
    retrasoCobroMs: 200,
  });
  const casos = crearCasosUso(almacen, pasarela, {
    tasaComisionPorDefecto: 0.1,
    diasPeriodoReclamo: 7,
    maxIntentosCompensacion: 3,
    tiemposCobro: { tiempoLimiteMs: 50, tiempoRespuestaMs: 20 },
    tiemposVerificacion: { antiguedadMs: 0, tiempoMaximoMs: 60_000 },
  });
  const app = crearApp({
    uow: almacen,
    iniciarCobro: casos.iniciarCobro,
    confirmarPago: casos.confirmarPago,
  });
  return { almacen, pasarela, casos, app };
}

const estadoDelPago = (app: ReturnType<typeof crearApp>, usuario = COMPRADOR) =>
  request(app).get(`/v1/pagos/pedidos/${PEDIDO}/estado`).set('X-Usuario-Id', usuario);

describe('ESC-PAG-01 visible: estado del pago y panel de cobros', () => {
  it('procesando → en verificación → confirmado por consulta, con un solo cargo enviado', async () => {
    const { app, pasarela, casos } = crearConPasarelaLenta();

    const cobro = await request(app)
      .post('/v1/cobros')
      .set('Idempotency-Key', PEDIDO)
      .send(cuerpoCobro());
    expect(cobro.status).toBe(201);
    expect((await estadoDelPago(app)).body).toMatchObject({
      estado: 'procesando',
      monto: '150.00',
    });

    await esperar(80);
    expect((await estadoDelPago(app)).body.estado).toBe('en_verificacion');

    const repetido = await request(app)
      .post('/v1/cobros')
      .set('Idempotency-Key', PEDIDO)
      .send(cuerpoCobro());
    expect(repetido.status).toBe(200);

    await casos.verificarPendientes.ejecutar();
    expect((await estadoDelPago(app)).body.estado).toBe('confirmado');
    expect(pasarela.cargosCreados).toBe(1);

    const panel = await request(app).get('/v1/operaciones/cobros').set(OPERACIONES);
    expect(panel.status).toBe(200);
    expect(panel.body.items).toHaveLength(1);
    expect(panel.body.items[0]).toMatchObject({
      pedidoId: PEDIDO,
      estado: 'confirmado',
      cargosEnviados: 1,
    });
    expect(panel.body.items[0].consultasEstado).toBeGreaterThanOrEqual(1);
    expect(panel.body.items[0].sinRespuestaEn).not.toBeNull();
  });

  it('el estado del pago solo lo ve su comprador; el panel de cobros solo Operaciones', async () => {
    const { app } = crearConPasarelaLenta();
    await request(app).post('/v1/cobros').set('Idempotency-Key', PEDIDO).send(cuerpoCobro());

    expect((await estadoDelPago(app, '77777777-7777-4777-8777-777777777777')).status).toBe(404);
    const otroPedido = await request(app)
      .get('/v1/pagos/pedidos/00000000-0000-4000-8000-000000000000/estado')
      .set('X-Usuario-Id', COMPRADOR);
    expect(otroPedido.status).toBe(404);

    expect((await request(app).get('/v1/operaciones/cobros')).status).toBe(403);
    expect(
      (await request(app).get('/v1/operaciones/cobros').set('X-Rol', 'comprador')).status,
    ).toBe(403);
  });
});

describe('ESC-PAG-06 visible: panel de webhooks rechazados', () => {
  it('registra cada webhook falso con su motivo y el pago sigue pendiente', async () => {
    const { app, almacen } = crearConPasarelaLenta('pendiente');
    await request(app).post('/v1/cobros').set('Idempotency-Key', PEDIDO).send(cuerpoCobro());
    const cuerpo = JSON.stringify({ referencia: `sim-${PEDIDO}` });
    const ahoraS = Math.floor(Date.now() / 1000);

    const sinFirma = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('content-type', 'application/json')
      .send(cuerpo);
    const inventada = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('content-type', 'application/json')
      .set('x-request-id', 'atacante')
      .set('x-signature', `ts=${ahoraS},v1=${'ab'.repeat(32)}`)
      .send(cuerpo);
    const vieja = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('content-type', 'application/json')
      .set('x-request-id', 'atacante')
      .set('x-signature', `ts=${ahoraS - 600},v1=${'ab'.repeat(32)}`)
      .send(cuerpo);
    expect([sinFirma.status, inventada.status, vieja.status]).toEqual([401, 401, 401]);
    expect(vieja.body.motivo).toBe('fuera_de_ventana');

    expect(almacen.eventosDeTipo('PagoConfirmado')).toHaveLength(0);
    expect((await estadoDelPago(app)).body.estado).not.toBe('confirmado');

    expect((await request(app).get('/v1/operaciones/webhooks-rechazados')).status).toBe(403);
    const panel = await request(app).get('/v1/operaciones/webhooks-rechazados').set(OPERACIONES);
    expect(panel.body.totales).toEqual({ firma_invalida: 2, fuera_de_ventana: 1, total: 3 });
    expect(panel.body.items).toHaveLength(3);
    expect(panel.body.items[0]).toMatchObject({
      motivo: 'fuera_de_ventana',
      referenciaDeclarada: `sim-${PEDIDO}`,
    });
  });

  it('un cuerpo mal formado responde 400 y no cuenta como ataque de firma', async () => {
    const { app } = crearConPasarelaLenta();
    const r = await request(app)
      .post('/v1/webhooks/pasarela')
      .set('x-signature', `ts=${Math.floor(Date.now() / 1000)},v1=ab`)
      .send('no-json');
    expect(r.status).toBe(400);
    const panel = await request(app).get('/v1/operaciones/webhooks-rechazados').set(OPERACIONES);
    expect(panel.body.totales.total).toBe(0);
  });
});
