import { describe, expect, it, vi } from 'vitest';
import {
  GeneradorEmbeddingsBedrock,
  type ClienteBedrock,
} from '../../src/adaptadores/salida/embeddings/generador-bedrock';
import {
  GeneradorEmbeddingsSimulado,
  vectorPorHash,
} from '../../src/adaptadores/salida/embeddings/generador-simulado';
import {
  CatalogoMemoria,
  IndiceMemoria,
} from '../../src/adaptadores/salida/memoria/indice-memoria';
import {
  armarConsulta,
  IndiceOpenSearch,
  MAPEO,
  type ClienteOpenSearch,
} from '../../src/adaptadores/salida/opensearch/indice-opensearch';
import {
  interpretarConsulta,
  NoEncontradoError,
  SolicitudInvalidaError,
} from '../../src/dominio/busqueda';
import { Buscador, Indexador } from '../../src/dominio/casos-uso';
import {
  DIMENSIONES_EMBEDDING,
  intentarEmbedding,
  similitudCoseno,
  textoParaEmbedding,
} from '../../src/dominio/embeddings';
import { crearEvento } from '../../src/dominio/eventos';
import type { DocumentoCatalogo, GeneradorEmbeddings } from '../../src/dominio/puertos';

const VENDEDOR = '44444444-4444-4444-8444-444444444444';
const ZAP1 = '11111111-1111-4111-8111-111111111111';
const ZAP2 = '22222222-2222-4222-8222-222222222222';
const OLLA = '33333333-3333-4333-8333-333333333333';
const PAUSADO = '55555555-5555-4555-8555-555555555555';

function producto(id: string, titulo: string, extra: Partial<DocumentoCatalogo> = {}) {
  return {
    productoId: id,
    vendedorId: VENDEDOR,
    categoriaId: 'deportes',
    titulo,
    descripcion: '',
    precio: '100.00',
    estado: 'disponible' as const,
    unidadesVendidas: 0,
    version: 1,
    visible: true,
    ...extra,
  };
}

const catalogo = () =>
  new CatalogoMemoria([
    producto(ZAP1, 'Zapatillas para correr livianas', { descripcion: 'Running asfalto' }),
    producto(ZAP2, 'Zapatillas running trail', { precio: '250.00' }),
    producto(OLLA, 'Olla de barro', { categoriaId: 'cocina', estado: 'agotado' }),
    producto(PAUSADO, 'Zapatillas running urbanas', { estado: 'no_disponible' }),
  ]);

const actualizado = (productoId: string) =>
  crearEvento(
    'ProductoActualizado',
    'svc-catalogo',
    { productoId, vendedorId: VENDEDOR, version: 1, estado: 'disponible' },
    productoId,
  );

async function indexarTodo(generador?: GeneradorEmbeddings) {
  const indice = new IndiceMemoria();
  const indexador = new Indexador(indice, catalogo(), generador);
  for (const id of [ZAP1, ZAP2, OLLA, PAUSADO])
    await indexador.productoActualizado(actualizado(id));
  return indice;
}

describe('GeneradorEmbeddingsSimulado (determinista por hash)', () => {
  it('devuelve 1024 dimensiones normalizadas y el mismo vector para el mismo texto', async () => {
    const g = new GeneradorEmbeddingsSimulado();
    const a = await g.generar('Zapatillas para correr');
    expect(a).toHaveLength(DIMENSIONES_EMBEDDING);
    expect(a).toEqual(await g.generar('Zapatillas para correr'));
    expect(Math.hypot(...a)).toBeCloseTo(1, 6);
    expect(vectorPorHash('')).toHaveLength(DIMENSIONES_EMBEDDING);
  });

  it('acerca textos que comparten palabras (sin tildes ni plural)', () => {
    const base = vectorPorHash('zapatillas running');
    expect(similitudCoseno(base, vectorPorHash('Zapatilla RUNNING trail'))).toBeGreaterThan(
      similitudCoseno(base, vectorPorHash('olla de barro')),
    );
  });
});

describe('GeneradorEmbeddingsBedrock (Titan v2, cliente simulado)', () => {
  it('pide 1024 dimensiones normalizadas y lee el embedding', async () => {
    const send = vi.fn(async () => ({
      body: new TextEncoder().encode(JSON.stringify({ embedding: [0.1, 0.2] })),
    }));
    const g = new GeneradorEmbeddingsBedrock('amazon.titan-embed-text-v2:0', {
      send,
    } as unknown as ClienteBedrock);
    expect(await g.generar('hola')).toEqual([0.1, 0.2]);
    const comando = (send.mock.calls[0] as unknown[])[0] as {
      input: { modelId: string; body: string };
    };
    expect(comando.input.modelId).toBe('amazon.titan-embed-text-v2:0');
    expect(JSON.parse(comando.input.body)).toEqual({
      inputText: 'hola',
      dimensions: 1024,
      normalize: true,
    });
  });

  it('falla si la respuesta no trae embedding', async () => {
    const g = new GeneradorEmbeddingsBedrock('m', {
      send: async () => ({ body: new TextEncoder().encode('{}') }),
    } as unknown as ClienteBedrock);
    await expect(g.generar('x')).rejects.toThrow('sin embedding');
  });
});

describe('intentarEmbedding (degradación, ESC-CAT-14)', () => {
  it('arma el texto del producto con título, descripción y categoría', () => {
    expect(textoParaEmbedding({ titulo: 'A', descripcion: 'B', categoriaId: 'c' })).toBe(
      'A\nB\nCategoría: c',
    );
  });

  it('devuelve undefined si el generador falla, tarda o responde otra dimensión', async () => {
    const resultados: string[] = [];
    const anotar = (r: string) => resultados.push(r);
    const lento: GeneradorEmbeddings = { generar: () => new Promise(() => {}) };
    expect(await intentarEmbedding(lento, 'x', anotar, 20)).toBeUndefined();
    const corto: GeneradorEmbeddings = { generar: async () => [1, 2] };
    expect(await intentarEmbedding(corto, 'x', anotar)).toBeUndefined();
    expect(await intentarEmbedding(undefined, 'x', anotar)).toBeUndefined();
    expect(resultados).toEqual(['error', 'error', 'sin_generador']);
  });
});

describe('Indexador con embeddings', () => {
  it('guarda el embedding y, si el generador falla, indexa igual sin vector', async () => {
    const conVector = await indexarTodo(new GeneradorEmbeddingsSimulado());
    expect(conVector.documentos.get(ZAP1)?.embedding).toHaveLength(1024);
    const roto: GeneradorEmbeddings = { generar: vi.fn().mockRejectedValue(new Error('Bedrock')) };
    const sinVector = await indexarTodo(roto);
    expect(sinVector.documentos.get(ZAP1)).toBeDefined();
    expect(sinVector.documentos.get(ZAP1)?.embedding).toBeUndefined();
  });

  it('la reconstrucción recalcula los embeddings', async () => {
    const indice = new IndiceMemoria();
    await new Indexador(indice, catalogo(), new GeneradorEmbeddingsSimulado()).reconstruir(2, 2);
    expect([...indice.documentos.values()].every((d) => d.embedding?.length === 1024)).toBe(true);
  });
});

describe('Búsqueda híbrida y similares (memoria)', () => {
  it('modo=hibrido encuentra por cercanía aunque no estén todas las palabras', async () => {
    const generador = new GeneradorEmbeddingsSimulado();
    const buscador = new Buscador(await indexarTodo(generador), generador);
    const texto = await buscador.buscar({ q: 'zapatillas maraton' });
    expect(texto.total).toBe(0);
    const hibrida = await buscador.buscar({ q: 'zapatillas maraton', modo: 'hibrido' });
    expect(hibrida.items.map((d) => d.productoId)).toContain(ZAP1);
    expect(hibrida.items.some((d) => 'embedding' in d)).toBe(false);
    const filtrada = await buscador.buscar({
      q: 'zapatillas',
      modo: 'hibrido',
      precioMax: '150',
      soloConStock: 'true',
      limite: '1',
    });
    expect(filtrada.items.map((d) => d.productoId)).toEqual([ZAP1]);
  });

  it('modo=hibrido sin generador disponible usa solo texto', async () => {
    const roto: GeneradorEmbeddings = { generar: vi.fn().mockRejectedValue(new Error('caído')) };
    const buscador = new Buscador(await indexarTodo(new GeneradorEmbeddingsSimulado()), roto);
    const r = await buscador.buscar({ q: 'zapatillas', modo: 'hibrido' });
    expect(r.total).toBeGreaterThan(0);
  });

  it('similares excluye el propio y los no disponibles; sin vector usa palabras', async () => {
    const generador = new GeneradorEmbeddingsSimulado();
    const buscador = new Buscador(await indexarTodo(generador), generador);
    const similares = await buscador.similares(ZAP1, '10');
    expect(similares[0].productoId).toBe(ZAP2);
    expect(similares.map((d) => d.productoId)).not.toContain(ZAP1);
    expect(similares.map((d) => d.productoId)).not.toContain(PAUSADO);

    const sinVector = new Buscador(await indexarTodo(undefined));
    expect((await sinVector.similares(ZAP1, undefined)).map((d) => d.productoId)).toEqual([ZAP2]);
  });

  it('valida el productoId, el límite y responde no encontrado', async () => {
    const buscador = new Buscador(new IndiceMemoria());
    await expect(buscador.similares('x', '5')).rejects.toThrow(SolicitudInvalidaError);
    await expect(buscador.similares(ZAP1, '11')).rejects.toThrow(SolicitudInvalidaError);
    await expect(buscador.similares(ZAP1, '5')).rejects.toThrow(NoEncontradoError);
    expect(() => interpretarConsulta({ modo: 'semantico' })).toThrow(SolicitudInvalidaError);
  });
});

describe('IndiceOpenSearch: k-NN, híbrida y more_like_this', () => {
  it('el mapeo declara knn_vector de 1024 con HNSW coseno', () => {
    expect(MAPEO.settings.index.knn).toBe(true);
    expect(MAPEO.mappings.properties.embedding).toMatchObject({
      type: 'knn_vector',
      dimension: 1024,
      method: { name: 'hnsw', space_type: 'cosinesimil' },
    });
  });

  it('sin modo la consulta es la de siempre; híbrida combina texto y knn con filtros', () => {
    const solo = armarConsulta(interpretarConsulta({ q: 'olla' }));
    expect(solo.query).toEqual({
      bool: {
        must: [{ multi_match: { query: 'olla', fields: ['titulo^3', 'descripcion'] } }],
        filter: [],
      },
    });
    expect(solo._source).toEqual({ excludes: ['embedding'] });
    const c = interpretarConsulta({
      q: 'olla',
      modo: 'hibrido',
      soloConStock: 'true',
      limite: '5',
    });
    c.vector = [0.5];
    const q = armarConsulta(c) as { size: number; query: { bool: Record<string, unknown> } };
    expect(q.size).toBe(5);
    const should = q.query.bool.should as Record<string, unknown>[];
    expect(should[1]).toMatchObject({
      knn: {
        embedding: {
          vector: [0.5],
          filter: { bool: { filter: [{ term: { estado: 'disponible' } }] } },
        },
      },
    });
    expect(q.query.bool.minimum_should_match).toBe(1);
  });

  function cliente(fuente: Record<string, unknown> | null) {
    const search = vi.fn(async () => ({
      body: { hits: { hits: [{ _source: { productoId: ZAP2 } }] } },
    }));
    return {
      search,
      get: vi.fn(async () => {
        if (!fuente) throw Object.assign(new Error('no'), { meta: { statusCode: 404 } });
        return { body: { _source: fuente } };
      }),
    } as unknown as ClienteOpenSearch & { search: typeof search };
  }

  it('similares usa knn si el producto tiene embedding y more_like_this si no', async () => {
    const conVector = cliente({
      productoId: ZAP1,
      titulo: 'Zapatillas',
      descripcion: '',
      embedding: [1],
    });
    expect(await new IndiceOpenSearch(conVector).similares(ZAP1, 3)).toEqual([
      { productoId: ZAP2 },
    ]);
    const cuerpo = (conVector.search.mock.calls[0] as unknown[])[0] as { body: { query: unknown } };
    expect(cuerpo.body.query).toMatchObject({ knn: { embedding: { vector: [1], k: 4 } } });

    const sinVector = cliente({ productoId: ZAP1, titulo: 'Zapatillas', descripcion: 'running' });
    await new IndiceOpenSearch(sinVector).similares(ZAP1, 3);
    const mlt = (sinVector.search.mock.calls[0] as unknown[])[0] as { body: { query: unknown } };
    expect(JSON.stringify(mlt.body.query)).toContain('more_like_this');

    expect(await new IndiceOpenSearch(cliente(null)).similares(ZAP1, 3)).toBeNull();
  });
});
