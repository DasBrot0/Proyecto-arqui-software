import { describe, expect, it, vi } from 'vitest';
import {
  ClienteBusqueda,
  ClienteCatalogo,
  ServicioNoDisponibleError,
} from '../../src/adaptadores/salida/rest/clientes-rest';
import { HerramientasCatalogo, ProductoNoEncontradoError } from '../../src/dominio/herramientas';
import { BusquedaFalsa, CatalogoFalso, CHALINA, CHOMPA, INEXISTENTE } from '../dobles';

describe('HerramientasCatalogo', () => {
  const crear = () => {
    const busqueda = new BusquedaFalsa();
    return { busqueda, h: new HerramientasCatalogo(busqueda, new CatalogoFalso(), 'consulta-1') };
  };

  it('buscar_productos resume los resultados, quita HTML y propaga el correlationId', async () => {
    const { busqueda, h } = crear();
    const r = await h.buscarProductos({ texto: 'alpaca', soloConStock: true, limite: 50 });
    expect(r.total).toBe(2);
    expect(r.productos[0]).toEqual({
      productoId: CHOMPA,
      titulo: 'Chompa de alpaca',
      descripcion: 'Tejida a mano en Puno',
      precio: 59.9,
      estado: 'disponible',
      categoriaId: 'textiles',
    });
    expect(busqueda.llamadas[0]).toMatchObject({
      correlationId: 'consulta-1',
      filtros: { limite: 10 },
    });
  });

  it('obtener_producto devuelve precio y stock vigentes o falla si no existe', async () => {
    const { h } = crear();
    expect(await h.obtenerProducto(CHOMPA)).toMatchObject({ precio: '59.90', stockDisponible: 12 });
    await expect(h.obtenerProducto(INEXISTENTE)).rejects.toThrow(ProductoNoEncontradoError);
  });

  it('productos_similares y listar_categorias (árbol aplanado)', async () => {
    const { h } = crear();
    expect((await h.productosSimilares(CHOMPA, 5)).productos.map((p) => p.productoId)).toEqual([
      CHALINA,
    ]);
    await expect(h.productosSimilares(INEXISTENTE, 5)).rejects.toThrow(ProductoNoEncontradoError);
    expect((await h.listarCategorias()).categorias).toEqual([
      { categoriaId: 'artesania', nombre: 'Artesanía', padreId: null },
      { categoriaId: 'textiles', nombre: 'Textiles', padreId: 'artesania' },
    ]);
  });
});

describe('Clientes REST', () => {
  const json = (cuerpo: unknown, status = 200) =>
    new Response(JSON.stringify(cuerpo), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  it('ClienteBusqueda usa modo=hibrido con filtros y trata 404 en similares como null', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json({ items: [{ productoId: CHOMPA }] }))
      .mockResolvedValueOnce(json({ error: 'no' }, 404))
      .mockResolvedValueOnce(json({ error: 'caído' }, 503));
    const c = new ClienteBusqueda('http://busqueda', 1000, fetchFn as typeof fetch);
    await c.buscar(
      { texto: 'chompa', precioMax: 100, categoriaId: 'textiles', soloConStock: true, limite: 3 },
      'corr',
    );
    const url = String(fetchFn.mock.calls[0][0]);
    expect(url).toContain('/v1/busqueda?q=chompa&modo=hibrido&limite=3');
    expect(url).toContain('categoria=textiles');
    expect(url).toContain('precioMax=100');
    expect(url).toContain('soloConStock=true');
    expect(fetchFn.mock.calls[0][1].headers['X-Correlation-Id']).toBe('corr');
    expect(await c.similares(CHOMPA, 5, 'corr')).toBeNull();
    await expect(c.similares(CHOMPA, 5, 'corr')).rejects.toThrow(ServicioNoDisponibleError);
  });

  it('ClienteCatalogo consulta precio y stock por POST y lee categorías', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json({ items: [{ productoId: CHOMPA, precio: '59.90' }] }))
      .mockResolvedValueOnce(json({ categorias: [{ id: 'a', nombre: 'A', padreId: null }] }));
    const c = new ClienteCatalogo('http://catalogo', 1000, fetchFn as typeof fetch);
    expect(await c.preciosStock([CHOMPA], 'corr')).toHaveLength(1);
    expect(fetchFn.mock.calls[0][0]).toBe('http://catalogo/v1/precios-stock/consultas');
    expect(fetchFn.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ productoIds: [CHOMPA] }),
    });
    expect(await c.categorias('corr')).toHaveLength(1);
  });
});
