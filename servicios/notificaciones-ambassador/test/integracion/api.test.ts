import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { crearApp } from '../../src/app';
import { EnviadorResiliente } from '../../src/enviador';
import { ProveedorSimulado } from '../../src/proveedores/proveedores';
import { ErrorProveedor } from '../../src/dominio/mensaje';

const POLITICA = {
  timeoutMs: 100,
  reintento: { intentos: 2, esperaBaseMs: 1, esperaMaximaMs: 2 },
  interruptor: { umbralErrorPorcentaje: 50, volumenMinimo: 2, esperaReaperturaMs: 60000 },
  tasa: { capacidad: 100, porSegundo: 100 },
};

const cuerpo = (clave: string, canal = 'whatsapp') => ({
  canal,
  destinatario: '+51999999999',
  plantilla: 'pago_confirmado',
  datos: { pedidoId: 'P1' },
  idempotencyKey: clave,
});

describe('API del ambassador', () => {
  it('envía, expone salud y métricas', async () => {
    const enviador = new EnviadorResiliente(
      { whatsapp: new ProveedorSimulado('wa'), correo: new ProveedorSimulado('correo') },
      POLITICA,
    );
    const app = crearApp(enviador);
    const res = await request(app).post('/v1/mensajes').send(cuerpo('a'));
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('enviado');
    expect((await request(app).post('/v1/mensajes').send({ canal: 'fax' })).status).toBe(400);
    expect((await request(app).get('/salud')).body.circuitos).toEqual({
      whatsapp: 'cerrado',
      correo: 'cerrado',
    });
    const metricas = await request(app).get('/metricas');
    expect(metricas.text).toContain('ambassador_envios_total');
    enviador.cerrar();
  });

  it('responde 502 al agotar reintentos y 503 con el circuito abierto', async () => {
    const enviador = new EnviadorResiliente(
      { whatsapp: new ProveedorSimulado('wa', 100), correo: new ProveedorSimulado('correo') },
      POLITICA,
    );
    const app = crearApp(enviador);
    expect((await request(app).post('/v1/mensajes').send(cuerpo('b'))).status).toBe(502);
    expect((await request(app).post('/v1/mensajes').send(cuerpo('c'))).status).toBe(502);
    const abierto = await request(app).post('/v1/mensajes').send(cuerpo('d'));
    expect(abierto.status).toBe(503);
    expect(abierto.body).toEqual({ error: 'circuito_abierto' });
    enviador.cerrar();
  });

  it('responde 429 con Retry-After al superar la tasa y 422 ante un rechazo del proveedor', async () => {
    const rechaza = new ProveedorSimulado('correo');
    rechaza.enviar = async () => {
      throw new ErrorProveedor('destinatario inválido', false, 400);
    };
    const enviador = new EnviadorResiliente(
      { whatsapp: new ProveedorSimulado('wa'), correo: rechaza },
      { ...POLITICA, tasa: { capacidad: 1, porSegundo: 0.5 } },
    );
    const app = crearApp(enviador);
    await request(app).post('/v1/mensajes').send(cuerpo('e'));
    const limitado = await request(app).post('/v1/mensajes').send(cuerpo('f'));
    expect(limitado.status).toBe(429);
    expect(limitado.headers['retry-after']).toBeDefined();
    expect((await request(app).post('/v1/mensajes').send(cuerpo('g', 'correo'))).status).toBe(422);
    enviador.cerrar();
  });
});
