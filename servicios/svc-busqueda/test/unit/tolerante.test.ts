import { describe, expect, it, vi } from 'vitest';
import { IndiceMemoria } from '../../src/adaptadores/salida/memoria/indice-memoria';
import {
  IndiceOpenSearch,
  VERSION_MAPEO,
  type ClienteOpenSearch,
} from '../../src/adaptadores/salida/opensearch/indice-opensearch';
import { interpretarConsulta, type DocumentoProducto } from '../../src/dominio/busqueda';

// Búsqueda tolerante (docs/busqueda/README.md). Las consultas reales de OpenSearch se prueban en
// test/integracion/opensearch.test.ts; aquí, el índice en memoria y la versión del mapeo.

const doc = (productoId: string, titulo: string): DocumentoProducto => ({
  productoId,
  vendedorId: 'v',
  categoriaId: null,
  titulo,
  descripcion: '',
  precio: 10,
  estado: 'disponible',
  unidadesVendidas: 0,
  version: 1,
});

function indice() {
  const i = new IndiceMemoria();
  for (const d of [
    doc('1', 'Chompa de alpaca'),
    doc('2', 'Cerámica de Chulucanas'),
    doc('3', 'Zapatillas de cuero'),
  ]) {
    i.documentos.set(d.productoId, d);
  }
  return i;
}

const titulos = async (q: string) =>
  (await indice().buscar(interpretarConsulta({ q }))).items.map((d) => d.titulo);

describe('Búsqueda tolerante en el índice en memoria', () => {
  it('encuentra con errores de tipeo, sin tildes y con palabras incompletas', async () => {
    expect(await titulos('alpca')).toEqual(['Chompa de alpaca']);
    expect(await titulos('zapatilas')).toEqual(['Zapatillas de cuero']);
    expect(await titulos('ceramica')).toEqual(['Cerámica de Chulucanas']);
    expect(await titulos('chulu')).toEqual(['Cerámica de Chulucanas']);
  });

  it('no acepta errores en palabras muy cortas ni cambios en la primera letra', async () => {
    expect(await titulos('xhompa')).toEqual([]);
    expect(await titulos('helicoptero')).toEqual([]);
  });

  it('propone «¿Quisiste decir…?» solo si corrige algo', async () => {
    const r = await indice().buscar(interpretarConsulta({ q: 'chompa de alpca' }));
    expect(r.sugerenciaCorreccion).toBe('chompa de alpaca');
    const bien = await indice().buscar(interpretarConsulta({ q: 'chompa de alpaca' }));
    expect(bien.sugerenciaCorreccion).toBeUndefined();
  });
});

describe('Versión del mapeo de OpenSearch', () => {
  const cliente = (mappings: Record<string, unknown>) =>
    ({
      indices: {
        exists: vi.fn(async () => ({ body: true })),
        getMapping: vi.fn(async () => ({ body: { 'productos-1': { mappings } } })),
      },
    }) as unknown as ClienteOpenSearch;

  it('pide reconstruir los índices con un mapeo anterior y deja el vigente', async () => {
    const sinMeta = new IndiceOpenSearch(cliente({ properties: { embedding: {} } }));
    expect(await sinMeta.asegurarIndice()).toBe('desactualizado');
    const viejo = new IndiceOpenSearch(cliente({ _meta: { version: VERSION_MAPEO - 1 } }));
    expect(await viejo.asegurarIndice()).toBe('desactualizado');
    const vigente = new IndiceOpenSearch(cliente({ _meta: { version: VERSION_MAPEO } }));
    expect(await vigente.asegurarIndice()).toBe('vigente');
  });
});
