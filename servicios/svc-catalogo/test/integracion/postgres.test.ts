import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { AlmacenCatalogoPg } from '../../src/adaptadores/salida/postgres/almacen-pg';
import { aplicarMigraciones } from '../../src/adaptadores/salida/postgres/migraciones';
import { crearPool } from '../../src/adaptadores/salida/postgres/pool';
import { CacheMemoria } from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ReaccionesCatalogo } from '../../src/dominio/casos-uso/eventos-entrantes';
import { ComandosProductos } from '../../src/dominio/casos-uso/productos';
import { SanitizadorHtml } from '../../src/adaptadores/salida/terceros/sanitizador-html';
import { crearEvento } from '../../src/dominio/eventos';
import { postgresDisponible, URL_PRUEBAS } from './entorno';

// Requiere `docker compose up -d postgres`; si no hay base, se salta.
const disponible = await postgresDisponible();

describe.skipIf(!disponible)('Catálogo sobre PostgreSQL', () => {
  const pool = crearPool(URL_PRUEBAS);
  const uow = new AlmacenCatalogoPg(pool, new ValidadorEventos());
  const cache = new CacheMemoria();
  afterAll(() => pool.end());

  it('publica, descuenta stock de forma idempotente y escribe el outbox', async () => {
    await aplicarMigraciones(pool);
    const vendedor = randomUUID();
    const producto = await new ComandosProductos(uow, cache, new SanitizadorHtml()).publicar(
      vendedor,
      { titulo: 'Producto integración', precio: 10, stock: 3 },
    );
    const pedidoId = randomUUID();
    const evento = crearEvento(
      'PagoConfirmado',
      'svc-pagos',
      {
        pagoId: randomUUID(),
        pedidoId,
        monto: '20.00',
        moneda: 'PEN',
        confirmadoEn: new Date().toISOString(),
        items: [{ productoId: producto.id, cantidad: 2 }],
      },
      pedidoId,
    );
    const reacciones = new ReaccionesCatalogo(uow, cache);
    await reacciones.pagoConfirmado(evento);
    await reacciones.pagoConfirmado(evento);
    const actual = await uow.leer((tx) => tx.productos.obtener(producto.id));
    expect(actual).toMatchObject({ stock: 1, unidadesVendidas: 2 });

    await reacciones.pedidoCancelado(
      crearEvento(
        'PedidoCancelado',
        'svc-pedidos',
        { pedidoId, motivo: 'prueba', canceladoEn: new Date().toISOString() },
        pedidoId,
      ),
    );
    expect((await uow.leer((tx) => tx.productos.obtener(producto.id)))!.stock).toBe(3);
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM outbox WHERE contenido->'datos'->>'productoId' = $1",
      [producto.id],
    );
    expect(rows[0].n).toBe(3);
  });
});
