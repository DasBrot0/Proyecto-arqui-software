import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ColaEstadosMemoria } from '../../src/adaptadores/salida/memoria/cola-estados-memoria';
import { firmar, leerSecretos, verificarFirma } from '../../src/api/webhooks';
import { crearApp } from '../../src/app';
import { entorno, subpedidoCreado } from '../unit/ayudas';

const SECRETO = randomUUID();

function crear(secretos: Record<string, string> = { 'courier-rapido': SECRETO }) {
  const e = entorno();
  const cola = new ColaEstadosMemoria();
  const app = crearApp({
    cotizacion: e.cotizacion,
    envios: e.envios,
    secretosWebhook: secretos,
    colaEstados: cola,
  });
  return { ...e, app, cola };
}

const ahora = () => String(Math.floor(Date.now() / 1000));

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

  it('ESC-LOG-05: webhook firmado con marca de tiempo; 401 y 0 entregas sin autenticación', async () => {
    const { app, envios, almacen, cola } = crear();
    almacen.estado.couriers.get('courier-provincia')!.activo = false;
    const evento = subpedidoCreado('Miraflores');
    const envio = (await envios.alCrearSubpedido(evento))!;
    expect(envio.courierId).toBe('courier-rapido');
    const enviar = (cuerpo: object | string, opciones: { firma?: string; ts?: string } = {}) => {
      const texto = typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo);
      const ts = opciones.ts ?? ahora();
      return request(app)
        .post('/v1/webhooks/couriers/courier-rapido')
        .set('content-type', 'application/json')
        .set('X-Qhatu-Timestamp', ts)
        .set('X-Qhatu-Firma', opciones.firma ?? firmar(SECRETO, ts, texto))
        .send(texto);
    };
    const entregado = {
      guia: envio.guia,
      estado: 'DELIVERED',
      fecha: '2026-11-20T10:00:00Z',
      evidencia: { tipo: 'foto', ref: 's3://x.jpg' },
    };
    // Ataques: firma inventada, cuerpo alterado, marca de tiempo vencida (reenvío), sin cabeceras
    expect((await enviar(entregado, { firma: 'abc' })).status).toBe(401);
    const ts = ahora();
    const firmaDeOtro = firmar(SECRETO, ts, JSON.stringify({ ...entregado, estado: 'PICKED_UP' }));
    expect((await enviar(entregado, { ts, firma: firmaDeOtro })).status).toBe(401);
    const viejo = String(Math.floor(Date.now() / 1000) - 301);
    expect((await enviar(entregado, { ts: viejo })).status).toBe(401);
    expect((await request(app).post('/v1/webhooks/couriers/courier-rapido').send({})).status).toBe(
      401,
    );
    // Courier sin secreto configurado
    expect((await request(app).post('/v1/webhooks/couriers/courier-andino').send({})).status).toBe(
      401,
    );
    expect(cola.mensajes).toHaveLength(0);
    expect(almacen.eventos).toHaveLength(0); // 0 entregas confirmadas sin autenticación
    const metricas = (await request(app).get('/metricas')).text;
    expect(metricas).toMatch(/webhook_rechazos_total\{[^}]*motivo="timestamp_vencido"/);
    expect(metricas).toMatch(/webhook_rechazos_total\{[^}]*motivo="firma_invalida"/);

    // ADR-LOG-02: firma válida -> 202 y a la cola; el Consumidor de estados lo aplica después
    const r1 = await enviar({ ...entregado, estado: 'PICKED_UP' });
    expect(r1.status).toBe(202);
    expect(r1.body.encolado).toBe(true);
    expect((await enviar({ ...entregado, estado: 'IN_TRANSIT' })).status).toBe(202);
    const tsEntrega = ahora();
    const texto = JSON.stringify(entregado);
    expect((await enviar(texto, { ts: tsEntrega })).status).toBe(202);
    // El mismo mensaje reenviado dentro de la ventana se encola, pero no se aplica dos veces
    expect((await enviar(texto, { ts: tsEntrega })).status).toBe(202);
    expect(almacen.eventos).toHaveLength(0); // el 202 no espera al procesamiento
    expect(await cola.drenar(envios)).toEqual(['aplicado', 'aplicado', 'aplicado', 'ignorado']);
    expect(almacen.eventos.map((ev) => ev.tipo)).toEqual(['EntregaConfirmada']);

    expect((await enviar('{malo')).status).toBe(400);
    cola.llena = true;
    expect((await enviar(entregado)).status).toBe(503);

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

  it('Strangler Fig: tras migrar courier-provincia a API su webhook se aplica; al revertir, no', async () => {
    const { app, envios, almacen, cola } = crear({ 'courier-provincia': 'sec-prv' });
    const coordinador = { 'X-Usuario-Id': randomUUID(), 'X-Rol': 'coordinador' };
    const migrar = (modoIntegracion: string) =>
      request(app)
        .patch('/v1/couriers/courier-provincia')
        .set(coordinador)
        .send({ modoIntegracion });
    expect((await migrar('API')).body.modoIntegracion).toBe('API');
    const envio = (await envios.alCrearSubpedido(subpedidoCreado('Ate')))!;
    expect(envio.courierId).toBe('courier-provincia');
    expect(envio.guia).toMatch(/^PRV-/); // guía generada por la API del courier, ya no ARC-
    const webhook = (estado: string) => {
      const ts = ahora();
      const texto = JSON.stringify({ guia: envio.guia, estado, fecha: new Date().toISOString() });
      return request(app)
        .post('/v1/webhooks/couriers/courier-provincia')
        .set('content-type', 'application/json')
        .set('X-Qhatu-Timestamp', ts)
        .set('X-Qhatu-Firma', firmar('sec-prv', ts, texto))
        .send(texto);
    };
    expect((await webhook('10')).status).toBe(202);
    expect(await cola.drenar(envios)).toEqual(['aplicado']);
    // Reversión sin desplegar: vuelve a ARCHIVO y su webhook deja de aplicarse
    expect((await migrar('ARCHIVO')).body.modoIntegracion).toBe('ARCHIVO');
    expect((await webhook('20')).status).toBe(202);
    const [error] = await cola.drenar(envios);
    expect(String(error)).toContain('integrado por archivo');
    expect(almacen.estado.envios.get(envio.subpedidoId)!.estado).toBe('RECOGIDO');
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
    const base = { cuerpo, timestamp: '1000', ahoraSegundos: 1100, ventanaSegundos: 300 };
    const firma = `sha256=${firmar('s', '1000', cuerpo)}`;
    expect(verificarFirma({ ...base, secreto: 's', firma })).toBeNull();
    expect(verificarFirma({ ...base, secreto: undefined, firma })).toBe('courier_sin_secreto');
    expect(verificarFirma({ ...base, secreto: 's', firma: undefined })).toBe('sin_firma');
    expect(verificarFirma({ ...base, secreto: 's', firma, timestamp: 'x' })).toBe('sin_timestamp');
    expect(verificarFirma({ ...base, secreto: 's', firma, ahoraSegundos: 1301 })).toBe(
      'timestamp_vencido',
    );
  });
});
