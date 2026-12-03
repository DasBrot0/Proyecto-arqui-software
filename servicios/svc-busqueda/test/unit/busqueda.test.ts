import { describe, expect, it, vi } from 'vitest';
import {
  CatalogoMemoria,
  IndiceMemoria,
} from '../../src/adaptadores/salida/memoria/indice-memoria';
import { IndiceConInterruptor } from '../../src/adaptadores/salida/opensearch/indice-con-interruptor';
import {
  armarConsulta,
  IndiceOpenSearch,
  type ClienteOpenSearch,
} from '../../src/adaptadores/salida/opensearch/indice-opensearch';
import { ClienteCatalogo } from '../../src/adaptadores/salida/rest/cliente-catalogo';
import {
  BusquedaDegradadaError,
  interpretarConsulta,
  SolicitudInvalidaError,
  type DocumentoProducto,
} from '../../src/dominio/busqueda';
import { Buscador, Indexador } from '../../src/dominio/casos-uso';
import { crearEvento } from '../../src/dominio/eventos';
import type { DocumentoCatalogo, IndiceProductos } from '../../src/dominio/puertos';

const VENDEDOR = '44444444-4444-4444-8444-444444444444';

function producto(
  id: string,
  titulo: string,
  precio: string,
  extra: Partial<DocumentoCatalogo> = {},
) {
  return {
    productoId: id,
    vendedorId: VENDEDOR,
    categoriaId: 'textiles',
    titulo,
    descripcion: '',
    precio,
    estado: 'disponible' as const,
    unidadesVendidas: 0,
    version: 1,
    visible: true,
    ...extra,
  };
}

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const ID3 = '33333333-3333-4333-8333-333333333333';

function evento(productoId: string, version: number, eliminado?: boolean) {
  return crearEvento(
    'ProductoActualizado',
    'svc-catalogo',
    {
      productoId,
      vendedorId: VENDEDOR,
      version,
      estado: 'disponible',
      ...(eliminado ? { eliminado } : {}),
    },
    productoId,
  );
}

describe('interpretarConsulta', () => {
  it('aplica valores por defecto y valida', () => {
    expect(interpretarConsulta({ q: ' chompa ' })).toMatchObject({
      texto: 'chompa',
      orden: 'relevancia',
      pagina: 1,
    });
    expect(() => interpretarConsulta({ orden: 'azar' })).toThrow(SolicitudInvalidaError);
    expect(() => interpretarConsulta({ precioMin: '-1' })).toThrow(SolicitudInvalidaError);
    expect(() => interpretarConsulta({ precioMin: '10', precioMax: '5' })).toThrow(
      SolicitudInvalidaError,
    );
  });
});

describe('Indexador y búsqueda en memoria', () => {
  it('indexa lo visible, ignora versiones viejas y quita lo oculto', async () => {
    const catalogo = new CatalogoMemoria([
      producto(ID1, 'Chompa de alpaca', '59.90', { version: 2, unidadesVendidas: 5 }),
      producto(ID2, 'Chalina de alpaca', '30.00', { categoriaId: 'accesorios' }),
      producto(ID3, 'Poncho', '120.00', { visible: false, version: 4 }),
    ]);
    const indice = new IndiceMemoria();
    const indexador = new Indexador(indice, catalogo);
    expect(await indexador.productoActualizado(evento(ID1, 2))).toBe(true);
    expect(await indexador.productoActualizado(evento(ID1, 2))).toBe(false); // duplicado
    expect(await indexador.productoActualizado(evento(ID2, 1))).toBe(true);
    await indexador.productoActualizado(evento(ID3, 4));
    expect(indice.documentos.has(ID3)).toBe(false);

    const buscador = new Buscador(indice);
    const res = await buscador.buscar({ q: 'ALPACA', orden: 'precio_asc' });
    expect(res.items.map((d) => d.productoId)).toEqual([ID2, ID1]);
    expect(res.conteoPorCategoria).toEqual({ textiles: 1, accesorios: 1 });
    const filtrado = await buscador.buscar({ q: 'alpaca', categoria: 'textiles', precioMax: '60' });
    expect(filtrado.total).toBe(1);
    expect((await buscador.buscar({ orden: 'mas_vendidos' })).items[0].productoId).toBe(ID1);
    expect(await buscador.sugerir('ch')).toEqual([]);
    expect(await buscador.sugerir('chal')).toEqual(['Chalina de alpaca']);

    expect(await indexador.productoActualizado(evento(ID1, 3, true))).toBe(true);
    expect(indice.documentos.has(ID1)).toBe(false);
  });

  it('reconstruye el índice con todas las páginas del catálogo', async () => {
    const lista = Array.from({ length: 5 }, (_, i) =>
      producto(`0000000${i}-0000-4000-8000-000000000000`, `Producto ${i}`, '10.00', {
        visible: i !== 4,
      }),
    );
    const indice = new IndiceMemoria();
    expect(await new Indexador(indice, new CatalogoMemoria(lista)).reconstruir(2)).toBe(4);
    expect(indice.documentos.size).toBe(4);
  });
});

describe('IndiceConInterruptor (modo degradado)', () => {
  it('abre el circuito ante fallas y responde BusquedaDegradada', async () => {
    const roto: IndiceProductos = {
      buscar: vi.fn().mockRejectedValue(new Error('OpenSearch caído')),
      sugerir: vi.fn().mockRejectedValue(new Error('caído')),
      indexar: vi.fn().mockResolvedValue(true),
      eliminar: vi.fn().mockResolvedValue(true),
      reconstruir: vi.fn().mockResolvedValue(0),
      similares: vi.fn().mockRejectedValue(new Error('caído')),
    };
    const indice = new IndiceConInterruptor(roto, { volumenMinimo: 2, esperaReintentoMs: 60_000 });
    const consulta = interpretarConsulta({});
    for (let i = 0; i < 3; i++) {
      await expect(indice.buscar(consulta)).rejects.toThrow(BusquedaDegradadaError);
    }
    expect(indice.abierto).toBe(true);
    expect(roto.buscar).toHaveBeenCalledTimes(2); // con el circuito abierto ya no se llama
    expect(await indice.sugerir('cho', 5)).toEqual([]);
    expect(await indice.indexar({} as DocumentoProducto)).toBe(true);
    expect(await indice.eliminar(ID1, 1)).toBe(true);
    expect(await indice.reconstruir((async function* () {})())).toBe(0);
    await expect(indice.similares(ID1, 5)).rejects.toThrow(BusquedaDegradadaError);
  });

  it('deja pasar las consultas cuando el índice responde', async () => {
    const indice = new IndiceConInterruptor(new IndiceMemoria());
    expect((await indice.buscar(interpretarConsulta({}))).total).toBe(0);
    expect(await indice.sugerir('abc', 5)).toEqual([]);
  });
});

describe('IndiceOpenSearch (cliente simulado)', () => {
  function clienteFalso(): ClienteOpenSearch & { llamadas: unknown[] } {
    const llamadas: unknown[] = [];
    const conflicto = Object.assign(new Error('conflict'), { meta: { statusCode: 409 } });
    return {
      llamadas,
      search: vi.fn(async (p) => {
        llamadas.push(p);
        return {
          body: {
            hits: { total: { value: 1 }, hits: [{ _source: { titulo: 'Chompa' } }] },
            aggregations: { categorias: { buckets: [{ key: 'textiles', doc_count: 1 }] } },
          },
        };
      }),
      index: vi.fn(async (p) => {
        if (p.version === 1) throw conflicto;
        return {};
      }),
      delete: vi.fn(async () => {
        throw Object.assign(new Error('no existe'), { meta: { statusCode: 404 } });
      }),
      bulk: vi.fn(async () => ({ body: { errors: false } })),
      get: vi.fn(async () => ({
        body: { _source: { productoId: ID1, titulo: 'Chompa', descripcion: 'alpaca' } as never },
      })),
      indices: {
        getMapping: vi.fn(async () => ({
          body: { 'productos-1': { mappings: { properties: {} } } },
        })),
        exists: vi.fn(async () => ({ body: false })),
        create: vi.fn(async () => ({})),
        getAlias: vi.fn(async () => ({ body: { 'productos-1': {} } })),
        updateAliases: vi.fn(async () => ({})),
        delete: vi.fn(async () => ({})),
      },
    };
  }

  it('arma la consulta con filtros, post_filter, agregaciones y orden', () => {
    const q = armarConsulta(
      interpretarConsulta({
        q: 'chompa',
        categoria: 'textiles',
        precioMin: '10',
        orden: 'precio_desc',
        pagina: '2',
      }),
    );
    expect(q).toMatchObject({
      from: 24,
      size: 24,
      post_filter: { term: { categoriaId: 'textiles' } },
      sort: [{ precio: 'desc' }],
    });
    expect(armarConsulta(interpretarConsulta({})).query.bool.must).toEqual([{ match_all: {} }]);
  });

  it('busca, sugiere, indexa con versión externa y reconstruye cambiando el alias', async () => {
    const cliente = clienteFalso();
    const indice = new IndiceOpenSearch(cliente);
    await indice.asegurarIndice();
    expect(cliente.indices.create).toHaveBeenCalled();
    const res = await indice.buscar(interpretarConsulta({ q: 'chompa' }));
    expect(res).toMatchObject({ total: 1, conteoPorCategoria: { textiles: 1 } });
    expect(await indice.sugerir('cho', 5)).toEqual(['Chompa']);
    const doc = { productoId: ID1, version: 2 } as DocumentoProducto;
    expect(await indice.indexar(doc)).toBe(true);
    expect(await indice.indexar({ ...doc, version: 1 })).toBe(false);
    expect(await indice.eliminar(ID1, 3)).toBe(false);
    async function* lotes() {
      yield [doc];
    }
    expect(await indice.reconstruir(lotes())).toBe(1);
    expect(cliente.indices.delete).toHaveBeenCalledWith({ index: 'productos-1' });
  });
});

describe('ClienteCatalogo', () => {
  it('llama a la exportación interna y propaga errores', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ productoId: ID1 }] })))
      .mockResolvedValueOnce(new Response('', { status: 500 }));
    const cliente = new ClienteCatalogo('http://catalogo', 1000, fetchFn as typeof fetch);
    expect(await cliente.porIds([ID1])).toHaveLength(1);
    expect(fetchFn.mock.calls[0][0]).toContain('/v1/interno/productos?ids=');
    await expect(cliente.pagina(1, 10)).rejects.toThrow('500');
  });
});
