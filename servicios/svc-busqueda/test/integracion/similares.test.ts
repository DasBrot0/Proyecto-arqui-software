import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  CatalogoMemoria,
  IndiceMemoria,
} from '../../src/adaptadores/salida/memoria/indice-memoria';
import { crearApp } from '../../src/app';

const base = {
  vendedorId: '44444444-4444-4444-8444-444444444444',
  categoriaId: 'deportes',
  descripcion: '',
  precio: '120.00',
  estado: 'disponible' as const,
  unidadesVendidas: 0,
  version: 1,
  visible: true,
};
const ZAP1 = '11111111-1111-4111-8111-111111111111';
const ZAP2 = '22222222-2222-4222-8222-222222222222';
const catalogo = new CatalogoMemoria([
  { ...base, productoId: ZAP1, titulo: 'Zapatillas para correr' },
  { ...base, productoId: ZAP2, titulo: 'Zapatillas running trail' },
]);

describe('API de búsqueda híbrida y similares', () => {
  const app = crearApp({ indice: new IndiceMemoria(), catalogo });

  it('modo=hibrido y GET /similares con embeddings simulados', async () => {
    await request(app).post('/v1/interno/reconstruccion').set('X-Rol', 'admin-catalogo');
    const hibrida = await request(app).get('/v1/busqueda?q=zapatillas%20maraton&modo=hibrido');
    expect(hibrida.status).toBe(200);
    expect(hibrida.body.items.length).toBeGreaterThan(0);
    expect(hibrida.body.items[0].embedding).toBeUndefined();

    const r = await request(app).get(`/v1/busqueda/productos/${ZAP1}/similares?limite=5`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((d: { productoId: string }) => d.productoId)).toEqual([ZAP2]);
  });

  it('responde 400 con límite inválido y 404 si el producto no está indexado', async () => {
    expect(
      (await request(app).get(`/v1/busqueda/productos/${ZAP1}/similares?limite=50`)).status,
    ).toBe(400);
    expect((await request(app).get('/v1/busqueda?modo=otro')).status).toBe(400);
    const r = await request(app).get(
      '/v1/busqueda/productos/99999999-9999-4999-8999-999999999999/similares',
    );
    expect(r.status).toBe(404);
  });

  it('con el generador caído, la híbrida sigue respondiendo solo por texto', async () => {
    const caida = crearApp({
      indice: new IndiceMemoria(),
      catalogo,
      generador: { generar: vi.fn().mockRejectedValue(new Error('Bedrock caído')) },
    });
    await request(caida).post('/v1/interno/reconstruccion').set('X-Rol', 'admin-catalogo');
    const r = await request(caida).get('/v1/busqueda?q=zapatillas&modo=hibrido');
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(2);
    const sim = await request(caida).get(`/v1/busqueda/productos/${ZAP1}/similares`);
    expect(sim.status).toBe(200); // more_like_this (palabras en común)
    expect(sim.body.items).toHaveLength(1);
  });
});
