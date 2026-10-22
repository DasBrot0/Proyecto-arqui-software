import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { RepositorioProductosMemoria } from '../../src/adaptadores/salida/repositorio-productos-memoria';
import { crearApp } from '../../src/app';

const CON_STOCK = '11111111-1111-4111-8111-111111111111';
const AGOTADO = '22222222-2222-4222-8222-222222222222';

describe('API de svc-catalogo', () => {
  const app = crearApp(new RepositorioProductosMemoria(undefined, 0));

  it('GET /salud responde ok', async () => {
    const res = await request(app).get('/salud');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ estado: 'ok' });
  });

  it('POST /v1/precios-stock/consultas devuelve precio y estado', async () => {
    const res = await request(app)
      .post('/v1/precios-stock/consultas')
      .send({ productoIds: [CON_STOCK, AGOTADO] });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0]).toMatchObject({ precio: '59.90', estado: 'disponible' });
    expect(res.body.items[1]).toMatchObject({ estado: 'agotado', stockDisponible: 0 });
  });

  it('responde 400 ante una solicitud inválida', async () => {
    const res = await request(app).post('/v1/precios-stock/consultas').send({ productoIds: [] });
    expect(res.status).toBe(400);
  });

  it('responde 500 y registra el error si la base falla', async () => {
    const appConFallas = crearApp(new RepositorioProductosMemoria(undefined, 100));
    const res = await request(appConFallas)
      .post('/v1/precios-stock/consultas')
      .send({ productoIds: [CON_STOCK] });
    expect(res.status).toBe(500);
  });

  it('GET /metricas expone las métricas en formato Prometheus', async () => {
    const res = await request(app).get('/metricas');
    expect(res.status).toBe(200);
    expect(res.text).toContain('http_solicitudes_total');
    expect(res.text).toContain('ruta="/v1/precios-stock/consultas"');
  });
});
