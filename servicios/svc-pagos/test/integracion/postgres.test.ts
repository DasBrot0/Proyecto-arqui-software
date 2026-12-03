import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { PasarelaSimulada } from '../../src/adaptadores/salida/pasarela/pasarela-simulada';
import { aplicarMigraciones } from '../../src/adaptadores/salida/postgres/migraciones';
import { UnidadDeTrabajoPg } from '../../src/adaptadores/salida/postgres/repositorios-pg';
import { crearCasosUso } from '../../src/composicion';
import { LiberarFondos, LiquidarVendedores } from '../../src/dominio/casos-uso/procesos';
import { crearEvento } from '../../src/dominio/eventos';
import { DIA, validador } from '../utilidades';
import { postgresDisponible, URL_PRUEBAS } from './entorno';

// Flujo completo contra PostgreSQL real (docker compose up -d). Se salta si no hay base.
const disponible = await postgresDisponible();

describe.skipIf(!disponible)('svc-pagos con PostgreSQL', () => {
  const pool = new Pool({ connectionString: URL_PRUEBAS });
  afterAll(() => pool.end());

  it('cobra, confirma, inicia el reclamo, compensa y libera con datos persistidos', async () => {
    await aplicarMigraciones(pool);
    const uow = new UnidadDeTrabajoPg(pool, validador);
    const pasarela = new PasarelaSimulada({ resultado: 'aprobado' });
    const casos = crearCasosUso(uow, pasarela, {
      tasaComisionPorDefecto: 0.1,
      diasPeriodoReclamo: 7,
      maxIntentosCompensacion: 3,
    });
    const pedidoId = randomUUID();
    const [subA, subB, vendA, vendB, prod] = [1, 2, 3, 4, 5].map(() => randomUUID());
    const cuerpo = {
      pedidoId,
      monto: '80.00',
      moneda: 'PEN',
      subpedidos: [
        {
          subpedidoId: subA,
          vendedorId: vendA,
          monto: '50.00',
          items: [{ productoId: prod, cantidad: 1 }],
        },
        {
          subpedidoId: subB,
          vendedorId: vendB,
          monto: '30.00',
          items: [{ productoId: prod, cantidad: 2 }],
        },
      ],
    };
    const { cobro } = await casos.iniciarCobro.ejecutar(pedidoId, cuerpo);
    expect((await casos.iniciarCobro.ejecutar(pedidoId, cuerpo)).cobro.id).toBe(cobro.id);
    expect(await casos.confirmarPago.desdePasarela(`sim-${pedidoId}`)).toBe('confirmado');

    const entregadoEn = new Date(Date.now() - 10 * DIA);
    const entrega = crearEvento(
      'EntregaConfirmada',
      'svc-logistica',
      {
        subpedidoId: subA,
        pedidoId,
        vendedorId: vendA,
        entregadoEn: entregadoEn.toISOString(),
        evidencia: { tipo: 'codigo', ref: '1234' },
      },
      pedidoId,
    );
    expect(await casos.custodia.entregaConfirmada(entrega)).toBe(true);
    expect(await casos.custodia.entregaConfirmada(entrega)).toBe(false);

    const disputa = crearEvento(
      'DisputaResuelta',
      'svc-vendedores',
      {
        disputaId: randomUUID(),
        subpedidoId: subB,
        vendedorId: vendB,
        resolucion: 'a_favor_comprador',
      },
      pedidoId,
    );
    await casos.custodia.disputaResuelta(disputa);
    expect((await casos.ejecutor.ejecutarPendientes()).ejecutadas).toBeGreaterThanOrEqual(1);

    await new LiberarFondos(uow).ejecutar(new Date());
    const saldo = await uow.ejecutar((tx) => tx.libro.saldo(`vendedor:${vendA}`));
    expect(saldo).toBe(4500);
    const { liquidacion } = await new LiquidarVendedores(uow).ejecutar();
    expect(liquidacion.detalles).toContainEqual({ vendedorId: vendA, montoCentimos: 4500 });

    const { rows } = await pool.query(
      `SELECT tipo FROM outbox WHERE contenido->>'correlationId' = $1 ORDER BY id`,
      [pedidoId],
    );
    expect(rows.map((f) => f.tipo)).toEqual(['PagoConfirmado', 'ReembolsoEmitido']);
  });
});
