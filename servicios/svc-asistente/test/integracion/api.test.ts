import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ModeloSimulado } from '../../src/adaptadores/salida/modelo/modelo-simulado';
import { LimitadorMemoria } from '../../src/adaptadores/salida/redis/limitador-redis';
import { crearApp } from '../../src/app';
import type { DependenciasAgente } from '../../src/dominio/agente';
import {
  CatalogoVigenteFalso,
  CHOMPA,
  HerramientasFalsas,
  ModeloGuionado,
  USUARIO,
} from '../dobles';

const app = (extra: Partial<DependenciasAgente> = {}) =>
  crearApp({
    modelo: new ModeloSimulado(),
    herramientas: new HerramientasFalsas(),
    catalogo: new CatalogoVigenteFalso(),
    limitador: new LimitadorMemoria(),
    habilitado: () => true,
    ...extra,
  });

const consultar = (a: ReturnType<typeof app>, mensaje: unknown, usuario = USUARIO) =>
  request(a).post('/v1/asistente/consultas').set('X-Usuario-Id', usuario).send({ mensaje });

describe('POST /v1/asistente/consultas', () => {
  it('200 con respuesta, productos validados y herramientasUsadas', async () => {
    const r = await consultar(app(), 'chompa de alpaca');
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['herramientasUsadas', 'productos', 'respuesta']);
    expect(r.body.productos[0]).toMatchObject({ productoId: CHOMPA });
    expect(r.body.herramientasUsadas).toContain('buscar_productos');
    expect(r.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('400 sin mensaje, 401 sin usuario y 400 con JSON inválido', async () => {
    const a = app();
    expect((await consultar(a, '')).status).toBe(400);
    expect((await request(a).post('/v1/asistente/consultas').send({ mensaje: 'x' })).status).toBe(
      401,
    );
    const roto = await request(a)
      .post('/v1/asistente/consultas')
      .set('content-type', 'application/json')
      .send('{roto');
    expect(roto.status).toBe(400);
  });

  it('503 con ASISTENTE_HABILITADO=false y si el modelo no responde', async () => {
    expect((await consultar(app({ habilitado: () => false }), 'chompa')).status).toBe(503);
    const r = await consultar(
      app({ modelo: new ModeloGuionado([new Error('Bedrock')]) }),
      'chompa',
    );
    expect(r.status).toBe(503);
  });

  it('GET /v1/asistente/estado refleja ASISTENTE_HABILITADO sin usuario ni caché', async () => {
    const encendido = await request(app()).get('/v1/asistente/estado');
    expect(encendido.status).toBe(200);
    expect(encendido.body).toEqual({ habilitado: true });
    expect(encendido.headers['cache-control']).toBe('no-store');
    const apagado = await request(app({ habilitado: () => false })).get('/v1/asistente/estado');
    expect(apagado.status).toBe(200);
    expect(apagado.body).toEqual({ habilitado: false });
  });

  it('429 en la consulta 11 del minuto, con Retry-After', async () => {
    const a = app();
    for (let i = 0; i < 10; i++) expect((await consultar(a, 'chompa')).status).toBe(200);
    const r = await consultar(a, 'chompa');
    expect(r.status).toBe(429);
    expect(r.headers['retry-after']).toBe('60');
    // Otro usuario no se ve afectado
    expect((await consultar(a, 'chompa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')).status).toBe(200);
  });

  it('504 al vencer el tiempo límite; expone salud y métricas', async () => {
    const lento = { conversar: () => new Promise<never>(() => {}) };
    const a = app({ modelo: lento, tiempoLimiteMs: 30 });
    expect((await consultar(a, 'chompa')).status).toBe(504);
    expect((await request(a).get('/salud')).body).toEqual({ estado: 'ok' });
    const m = await request(a).get('/metricas');
    expect(m.text).toContain('asistente_consultas_total{resultado="tiempo_agotado"');
    expect(m.text).toContain('asistente_herramientas_total');
    expect(m.text).toContain('asistente_productos_descartados_total');
  });
});
