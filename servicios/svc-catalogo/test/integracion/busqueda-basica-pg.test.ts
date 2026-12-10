import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { AlmacenCatalogoPg } from '../../src/adaptadores/salida/postgres/almacen-pg';
import { aplicarMigraciones } from '../../src/adaptadores/salida/postgres/migraciones';
import { crearPool } from '../../src/adaptadores/salida/postgres/pool';
import type { ProductoCatalogo } from '../../src/dominio/catalogo';
import { BusquedaBasica } from '../../src/dominio/casos-uso/busqueda-basica';
import { postgresDisponible, URL_PRUEBAS } from './entorno';

// Búsqueda básica de respaldo sobre PostgreSQL real (ESC-CAT-01, 004_busqueda_basica.sql).
// Requiere `docker compose up -d postgres`; si no hay base, se salta.
const disponible = await postgresDisponible();

describe.skipIf(!disponible)('Búsqueda básica sobre PostgreSQL', () => {
  const pool = crearPool(URL_PRUEBAS);
  const uow = new AlmacenCatalogoPg(pool);
  const busqueda = new BusquedaBasica(uow);
  // Palabra única por corrida: la base de pruebas se comparte con otras pruebas
  const marca = `zq${randomUUID().slice(0, 8)}`;
  afterAll(() => pool.end());

  const producto = (datos: Partial<ProductoCatalogo>): ProductoCatalogo => ({
    id: randomUUID(),
    vendedorId: randomUUID(),
    categoriaId: null,
    titulo: '',
    descripcion: '',
    precio: 10,
    stock: 5,
    activo: true,
    ocultoPorSuspension: false,
    estadoModeracion: 'publicado',
    atributos: {},
    unidadesVendidas: 0,
    version: 1,
    actualizadoEn: new Date(),
    ...datos,
  });

  it('usa la función sin tildes, el índice de trigramas', async () => {
    await aplicarMigraciones(pool);
    const enTitulo = producto({ titulo: `Canción ${marca} en vinilo`, precio: 30 });
    const enDescripcion = producto({
      titulo: `Disco ${marca}`,
      descripcion: 'Incluye una CANCION inédita',
      precio: 20,
      unidadesVendidas: 50,
    });
    const oculto = producto({ titulo: `Canción ${marca} oculta`, activo: false });
    const agotado = producto({ titulo: `Canción ${marca} agotada`, stock: 0 });
    await uow.ejecutar(async (tx) => {
      for (const p of [enTitulo, enDescripcion, oculto, agotado]) await tx.productos.guardar(p);
    });

    const res = await busqueda.buscar({ q: `cancion ${marca}` });
    const ids = res.items.map((p) => p.productoId);
    expect(res.total).toBe(3);
    expect(ids).not.toContain(oculto.id);
    // relevancia: primero los que tienen todas las palabras en el título
    expect(ids.indexOf(enDescripcion.id)).toBe(2);

    const conStock = await busqueda.buscar({ q: marca, soloConStock: 'true', orden: 'precio_asc' });
    expect(conStock.items.map((p) => p.productoId)).toEqual([enDescripcion.id, enTitulo.id]);

    const { rows } = await pool.query(
      "SELECT 1 FROM pg_indexes WHERE indexname = 'producto_texto_trgm'",
    );
    expect(rows).toHaveLength(1);
  });
});
