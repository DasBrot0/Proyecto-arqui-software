import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { aplicarMigraciones } from '../../src/adaptadores/salida/postgres/migraciones';
import { crearPool } from '../../src/adaptadores/salida/postgres/pool';
import {
  RepositorioPedidosPg,
  UnidadDeTrabajoPg,
} from '../../src/adaptadores/salida/postgres/repositorio-pedidos-pg';
import { CarritoMemoria } from '../../src/adaptadores/salida/memoria/pedidos-memoria';
import { Checkout } from '../../src/dominio/casos-uso/checkout';
import { SagaCompra } from '../../src/dominio/casos-uso/saga-compra';
import { crearEvento } from '../../src/dominio/eventos';
import { MaquinaEstados } from '../../src/dominio/estados';
import { CatalogoFalso, CobrosFalso, CotizadorFalso, SOLICITUD } from '../dobles';
import { postgresDisponible, URL_PRUEBAS } from './entorno';

// Requiere `docker compose up -d` (PostgreSQL en localhost:5432); si no, se salta.
const disponible = await postgresDisponible();

describe.skipIf(!disponible)('svc-pedidos con PostgreSQL', () => {
  const pool = crearPool(URL_PRUEBAS);
  afterAll(() => pool.end());

  it('crea el pedido, confirma el pago una sola vez y escribe el outbox', async () => {
    await aplicarMigraciones(pool);
    const repo = new RepositorioPedidosPg(pool);
    const uow = new UnidadDeTrabajoPg(pool, new ValidadorEventos());
    const maquina = new MaquinaEstados(await repo.transiciones());
    const checkout = new Checkout({
      catalogo: new CatalogoFalso(),
      cotizador: new CotizadorFalso(),
      cobros: new CobrosFalso(),
      carritos: new CarritoMemoria(),
      pedidos: repo,
      uow,
      distritoOrigen: 'Lima',
    });
    const { pedido } = await checkout.ejecutar({
      ...SOLICITUD,
      compradorId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    const saga = new SagaCompra(uow, maquina);
    const evento = crearEvento(
      'PagoConfirmado',
      'svc-pagos',
      {
        pagoId: randomUUID(),
        pedidoId: pedido.id,
        monto: '264.80',
        moneda: 'PEN',
        confirmadoEn: new Date().toISOString(),
      },
      'c',
    );
    await saga.alConfirmarPago(evento);
    await saga.alConfirmarPago(evento);
    expect((await repo.obtener(pedido.id))?.estado).toBe('pagado');
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM outbox WHERE tipo = 'SubpedidoCreado' AND contenido->'datos'->>'pedidoId' = $1",
      [pedido.id],
    );
    expect(rows[0].n).toBe(2);
  });
});
