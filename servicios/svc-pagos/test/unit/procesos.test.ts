import { describe, expect, it } from 'vitest';
import { FacturacionSimulada } from '../../src/adaptadores/salida/facturacion/facturacion-simulada';
import {
  ConciliarTransacciones,
  EmitirComprobantes,
  LiberarFondos,
  LiquidarVendedores,
  compararConReporte,
} from '../../src/dominio/casos-uso/procesos';
import type { Cobro } from '../../src/dominio/modelo';
import {
  crearEntorno,
  DIA,
  entrega,
  pedidoPagado,
  SUB_A,
  SUB_B,
  VEND_A,
  VEND_B,
} from '../utilidades';

describe('LiquidarVendedores', () => {
  it('genera una orden por vendedor con saldo y deja su saldo en cero', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const entregadoEn = new Date('2026-11-01T10:00:00Z');
    await e.casos.custodia.entregaConfirmada(entrega(SUB_A, entregadoEn));
    await e.casos.custodia.entregaConfirmada(entrega(SUB_B, entregadoEn));
    await new LiberarFondos(e.almacen).ejecutar(new Date(entregadoEn.getTime() + 7 * DIA));

    const { liquidacion } = await new LiquidarVendedores(e.almacen, 1).ejecutar(); // lotes de 1
    expect(liquidacion).toMatchObject({ estado: 'CERRADA', vendedores: 2, totalCentimos: 13500 });
    expect(liquidacion.detalles).toEqual([
      { vendedorId: VEND_A, montoCentimos: 9000 },
      { vendedorId: VEND_B, montoCentimos: 4500 },
    ]);
    const r = await e.almacen.ejecutar((tx) => tx.retenciones.porSubpedido(SUB_A));
    expect(r?.liquidacionId).toBe(liquidacion.id);
    expect((await new LiquidarVendedores(e.almacen).ejecutar()).liquidacion.vendedores).toBe(0);
  });
});

describe('Conciliación', () => {
  const cobro = (referencia: string, montoCentimos: number) =>
    ({ id: referencia, referenciaPasarela: referencia, montoCentimos }) as Cobro;

  it('detecta faltantes de ambos lados y montos distintos', () => {
    const diferencias = compararConReporte(
      [cobro('a', 100), cobro('b', 200), cobro('c', 300)],
      [
        { referencia: 'a', montoCentimos: 100, estado: 'aprobado' },
        { referencia: 'b', montoCentimos: 250, estado: 'aprobado' },
        { referencia: 'd', montoCentimos: 400, estado: 'aprobado' },
        { referencia: 'e', montoCentimos: 500, estado: 'rechazado' },
      ],
    );
    expect(diferencias.map((d) => [d.tipo, d.referencia])).toEqual([
      ['MONTO_DISTINTO', 'b'],
      ['FALTA_EN_PASARELA', 'c'],
      ['FALTA_EN_QHATU', 'd'],
    ]);
  });

  it('concilia el día con el reporte de la pasarela sin diferencias', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const c = await new ConciliarTransacciones(e.almacen, e.pasarela).ejecutar(new Date());
    expect(c.cobrosRevisados).toBe(1);
    expect(c.diferencias).toEqual([]);
    expect(e.almacen.conciliaciones).toHaveLength(1);
  });
});

describe('Facturación de comisiones', () => {
  it('emite los comprobantes y reintenta los que fallaron', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const entregadoEn = new Date('2026-11-01T10:00:00Z');
    await e.casos.custodia.entregaConfirmada(entrega(SUB_A, entregadoEn));
    await e.casos.custodia.entregaConfirmada(entrega(SUB_B, entregadoEn));
    await new LiberarFondos(e.almacen).ejecutar(new Date(entregadoEn.getTime() + 7 * DIA));

    const facturar = new EmitirComprobantes(e.almacen, new FacturacionSimulada(1));
    expect(await facturar.ejecutar()).toEqual({ emitidos: 1, fallidos: 1 });
    expect(await facturar.ejecutar()).toEqual({ emitidos: 1, fallidos: 0 });
    expect(await facturar.ejecutar()).toEqual({ emitidos: 0, fallidos: 0 });
  });
});
