import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  CatalogoMemoria,
  IndiceMemoria,
} from '../../src/adaptadores/salida/memoria/indice-memoria';
import { IndiceConInterruptor } from '../../src/adaptadores/salida/opensearch/indice-con-interruptor';
import { crearApp } from '../../src/app';
import type { IndiceProductos } from '../../src/dominio/puertos';

const catalogo = new CatalogoMemoria([
  {
    productoId: '11111111-1111-4111-8111-111111111111',
    vendedorId: '44444444-4444-4444-8444-444444444444',
    categoriaId: null,
    titulo: 'Chompa de alpaca',
    descripcion: 'Tejida a mano',
    precio: '59.90',
    estado: 'disponible',
    unidadesVendidas: 0,
    version: 1,
    visible: true,
  },
]);

describe('API de svc-busqueda', () => {
  const app = crearApp({ indice: new IndiceMemoria(), catalogo });

  it('reconstruye el índice (solo admin) y busca', async () => {
    expect((await request(app).post('/v1/interno/reconstruccion')).status).toBe(403);
    const r = await request(app).post('/v1/interno/reconstruccion').set('X-Rol', 'admin-catalogo');
    expect(r.body).toEqual({ indexados: 1 });
    const res = await request(app).get('/v1/busqueda?q=alpaca');
    expect(res.status).toBe(200);
    expect(res.body.items[0].titulo).toBe('Chompa de alpaca');
    const sug = await request(app).get('/v1/sugerencias?q=cho');
    expect(sug.body.sugerencias).toEqual(['Chompa de alpaca']);
  });

  it('responde 400 ante parámetros inválidos y expone salud y métricas', async () => {
    expect((await request(app).get('/v1/busqueda?orden=azar')).status).toBe(400);
    expect((await request(app).get('/salud')).body).toEqual({ estado: 'ok' });
    expect((await request(app).get('/metricas')).text).toContain('http_solicitudes_total');
  });

  it('responde 503 en modo degradado si OpenSearch no responde', async () => {
    const roto = {
      buscar: vi.fn().mockRejectedValue(new Error('caído')),
    } as unknown as IndiceProductos;
    const degradada = crearApp({ indice: new IndiceConInterruptor(roto) });
    const res = await request(degradada).get('/v1/busqueda?q=x');
    expect(res.status).toBe(503);
    expect(res.body.modo).toBe('degradado');
  });

  it('responde 500 ante errores inesperados', async () => {
    const roto = {
      buscar: vi.fn().mockRejectedValue(new Error('x')),
    } as unknown as IndiceProductos;
    expect((await request(crearApp({ indice: roto })).get('/v1/busqueda')).status).toBe(500);
  });
});
