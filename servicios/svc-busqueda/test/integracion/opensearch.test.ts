import { randomUUID } from 'node:crypto';
import { Client } from '@opensearch-project/opensearch';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { armarConsulta, MAPEO } from '../../src/adaptadores/salida/opensearch/indice-opensearch';
import { interpretarConsulta, type DocumentoProducto } from '../../src/dominio/busqueda';

// Búsqueda tolerante sobre OpenSearch real (docs/busqueda/README.md). Usa un índice temporal con el
// mismo mapeo y las mismas consultas que el adaptador. Requiere `docker compose up -d opensearch`;
// si no responde, se salta.
const URL = process.env.OPENSEARCH_URL_PRUEBAS ?? 'http://localhost:9200';
const cliente = new Client({ node: URL });
const disponible = await cliente.cluster
  .health({ timeout: '2s' })
  .then(() => true)
  .catch(() => false);

const INDICE = `qhatu-prueba-${randomUUID()}`;

const doc = (titulo: string, descripcion = '', unidadesVendidas = 0): DocumentoProducto => ({
  productoId: randomUUID(),
  vendedorId: randomUUID(),
  categoriaId: null,
  titulo,
  descripcion,
  precio: 10,
  estado: 'disponible',
  unidadesVendidas,
  version: 1,
});

const PRODUCTOS = [
  doc('Chompa de alpaca', 'Tejida a mano en Puno'),
  doc('Cerámica de Chulucanas', 'Vasija pintada a mano'),
  doc('Canción criolla en vinilo', 'Disco de colección'),
  doc('Zapatillas de cuero', 'Hechas en Trujillo'),
  doc('Café de Villa Rica', 'Tostado medio'),
];

async function buscar(q: string) {
  const { body } = await cliente.search({
    index: INDICE,
    body: armarConsulta(interpretarConsulta({ q })) as Record<string, unknown>,
  });
  return {
    titulos: body.hits.hits.map((h: { _source: DocumentoProducto }) => h._source.titulo),
    correccion: (body.suggest as any)?.correccion?.[0]?.options?.[0]?.text as string | undefined,
  };
}

describe.skipIf(!disponible)('Búsqueda tolerante sobre OpenSearch', () => {
  beforeAll(async () => {
    await cliente.indices.create({ index: INDICE, body: MAPEO as Record<string, unknown> });
    await cliente.bulk({
      refresh: true,
      body: PRODUCTOS.flatMap((d) => [{ index: { _index: INDICE, _id: d.productoId } }, d]),
    });
  });
  afterAll(async () => {
    await cliente.indices.delete({ index: INDICE }).catch(() => undefined);
  });

  it('encuentra con errores de tipeo', async () => {
    expect((await buscar('alpca')).titulos[0]).toBe('Chompa de alpaca');
    expect((await buscar('chomap')).titulos[0]).toBe('Chompa de alpaca');
    expect((await buscar('zapatilas')).titulos[0]).toBe('Zapatillas de cuero');
    expect((await buscar('chulucanaz')).titulos[0]).toBe('Cerámica de Chulucanas');
  });

  it('no distingue tildes ni plurales', async () => {
    expect((await buscar('cancion')).titulos[0]).toBe('Canción criolla en vinilo');
    expect((await buscar('ceramicas')).titulos[0]).toBe('Cerámica de Chulucanas');
    expect((await buscar('CAFÉ')).titulos[0]).toBe('Café de Villa Rica');
  });

  it('completa la última palabra incompleta', async () => {
    expect((await buscar('zapati')).titulos[0]).toBe('Zapatillas de cuero');
    expect((await buscar('chompa alp')).titulos[0]).toBe('Chompa de alpaca');
  });

  it('la coincidencia exacta va antes que la aproximada y no trae ruido', async () => {
    // «cafe» coincide exacto con Café; no debe traer productos sin relación
    expect((await buscar('cafe')).titulos).toEqual(['Café de Villa Rica']);
    expect((await buscar('helicoptero')).titulos).toEqual([]);
  });

  it('propone «¿Quisiste decir…?» solo cuando hay una corrección con resultados', async () => {
    expect((await buscar('chompa de alpca')).correccion).toBe('chompa de alpaca');
    expect((await buscar('chompa de alpaca')).correccion).toBeUndefined();
    expect((await buscar('helicoptero')).correccion).toBeUndefined();
  });
});
