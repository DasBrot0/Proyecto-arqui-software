import { describe, expect, it } from 'vitest';
import { LiberarFondos, LiquidarVendedores } from '../../src/dominio/casos-uso/procesos';
import {
  CUENTA_COMISIONES,
  CUENTA_CUSTODIA,
  CUENTA_REEMBOLSOS,
  cuentaVendedor,
} from '../../src/dominio/libro-mayor';
import {
  crearEntorno,
  cuerpoCobro,
  DIA,
  disputaAbierta,
  disputaResuelta,
  entrega,
  pedidoCancelado,
  pedidoPagado,
  PEDIDO,
  SUB_A,
  SUB_B,
  VEND_A,
} from '../utilidades';

const retencion = (e: ReturnType<typeof crearEntorno>, sub: string) =>
  e.almacen.ejecutar((tx) => tx.retenciones.porSubpedido(sub));

describe('Custodia: periodo de reclamo y liberación', () => {
  it('EntregaConfirmada inicia el periodo de reclamo una sola vez aunque llegue duplicado', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const entregadoEn = new Date('2026-11-01T10:00:00Z');
    const evento = entrega(SUB_A, entregadoEn);
    expect(await e.casos.custodia.entregaConfirmada(evento)).toBe(true);
    expect(await e.casos.custodia.entregaConfirmada(evento)).toBe(false); // ESC-PAG-10
    // Otro evento (eventId nuevo) para el mismo subpedido tampoco reinicia el periodo
    await e.casos.custodia.entregaConfirmada(entrega(SUB_A, new Date('2026-11-05T10:00:00Z')));
    const r = await retencion(e, SUB_A);
    expect(r?.reclamoHasta?.toISOString()).toBe('2026-11-08T10:00:00.000Z');
  });

  it('libera al vencer el periodo sin disputa, descontando la comisión', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const entregadoEn = new Date('2026-11-01T10:00:00Z');
    await e.casos.custodia.entregaConfirmada(entrega(SUB_A, entregadoEn));
    const liberar = new LiberarFondos(e.almacen);

    expect((await liberar.ejecutar(new Date(entregadoEn.getTime() + 6 * DIA))).liberadas).toBe(0);
    const r = await liberar.ejecutar(new Date(entregadoEn.getTime() + 7 * DIA));
    expect(r).toEqual({ liberadas: 1, comisionCentimos: 1000 });
    expect(e.almacen.saldo(cuentaVendedor(VEND_A))).toBe(9000);
    expect(e.almacen.saldo(CUENTA_COMISIONES)).toBe(1000);
    expect(e.almacen.saldo(CUENTA_CUSTODIA)).toBe(5000); // queda el subpedido B
    expect((await retencion(e, SUB_A))?.estado).toBe('LIBERADA');
  });

  it('DisputaAbierta suspende la liberación y a_favor_vendedor la reanuda', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const entregadoEn = new Date('2026-11-01T10:00:00Z');
    await e.casos.custodia.entregaConfirmada(entrega(SUB_A, entregadoEn));
    await e.casos.custodia.disputaAbierta(disputaAbierta(SUB_A));
    const vencido = new Date(entregadoEn.getTime() + 8 * DIA);
    expect((await new LiberarFondos(e.almacen).ejecutar(vencido)).liberadas).toBe(0);
    expect((await retencion(e, SUB_A))?.estado).toBe('EN_DISPUTA');

    await e.casos.custodia.disputaResuelta(disputaResuelta(SUB_A, 'a_favor_vendedor'));
    expect((await new LiberarFondos(e.almacen).ejecutar(vencido)).liberadas).toBe(1);
  });
});

describe('Compensating Transaction', () => {
  it('disputa a favor del comprador: reembolso total, retención anulada y ReembolsoEmitido', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    await e.casos.custodia.disputaAbierta(disputaAbierta(SUB_A));
    await e.casos.custodia.disputaResuelta(disputaResuelta(SUB_A, 'a_favor_comprador'));
    expect((await retencion(e, SUB_A))?.estado).toBe('EN_COMPENSACION');

    expect(await e.casos.ejecutor.ejecutarPendientes()).toEqual({ ejecutadas: 1, fallidas: 0 });
    expect(await e.casos.ejecutor.ejecutarPendientes()).toEqual({ ejecutadas: 0, fallidas: 0 });

    expect((await retencion(e, SUB_A))?.estado).toBe('REEMBOLSADA');
    expect(e.almacen.saldo(CUENTA_REEMBOLSOS)).toBe(10000);
    expect(e.almacen.saldo(CUENTA_CUSTODIA)).toBe(5000);
    expect(e.pasarela.reembolsos.get(`reembolso:${SUB_A}`)?.montoCentimos).toBe(10000);
    const [reembolso] = e.almacen.eventosDeTipo('ReembolsoEmitido');
    expect(reembolso.datos).toMatchObject({
      pedidoId: PEDIDO,
      subpedidoId: SUB_A,
      monto: '100.00',
      motivo: 'disputa_a_favor_comprador',
      ajusteLiquidacion: false,
    });
  });

  it('disputa parcial: reembolsa una parte y el resto se libera al vendedor', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const entregadoEn = new Date('2026-11-01T10:00:00Z');
    await e.casos.custodia.entregaConfirmada(entrega(SUB_A, entregadoEn));
    await e.casos.custodia.disputaAbierta(disputaAbierta(SUB_A));
    await e.casos.custodia.disputaResuelta(disputaResuelta(SUB_A, 'parcial', '30.00'));
    await e.casos.ejecutor.ejecutarPendientes();
    await new LiberarFondos(e.almacen).ejecutar(new Date(entregadoEn.getTime() + 8 * DIA));

    expect(e.almacen.saldo(CUENTA_REEMBOLSOS)).toBe(3000);
    expect(e.almacen.saldo(cuentaVendedor(VEND_A))).toBe(6300); // 70.00 - 10%
    expect(e.almacen.eventosDeTipo('ReembolsoEmitido')[0].datos).toMatchObject({
      monto: '30.00',
      motivo: 'disputa_parcial',
    });
  });

  it('PedidoCancelado antes del pago solo cancela; después del pago compensa cada subpedido', async () => {
    const sinPago = crearEntorno();
    await sinPago.casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    await sinPago.casos.custodia.pedidoCancelado(pedidoCancelado());
    expect((await retencion(sinPago, SUB_A))?.estado).toBe('CANCELADA');
    expect(await sinPago.casos.ejecutor.ejecutarPendientes()).toEqual({
      ejecutadas: 0,
      fallidas: 0,
    });
    const cobro = await sinPago.almacen.ejecutar((tx) => tx.cobros.buscarPorClave(PEDIDO));
    expect(cobro?.estado).toBe('cancelado');

    const pagado = crearEntorno();
    await pedidoPagado(pagado);
    const evento = pedidoCancelado();
    await pagado.casos.custodia.pedidoCancelado(evento);
    await pagado.casos.custodia.pedidoCancelado(evento); // duplicado sin efecto
    expect(await pagado.casos.ejecutor.ejecutarPendientes()).toEqual({
      ejecutadas: 2,
      fallidas: 0,
    });
    expect(pagado.almacen.saldo(CUENTA_REEMBOLSOS)).toBe(15000);
    expect(pagado.almacen.saldo(CUENTA_CUSTODIA)).toBe(0);
    expect(pagado.almacen.eventosDeTipo('ReembolsoEmitido')).toHaveLength(2);
  });

  it('si la pasarela falla, sigue PENDIENTE y el reintento la ejecuta sin reembolsar dos veces', async () => {
    const e = crearEntorno({ fallarReembolsos: 1 });
    await pedidoPagado(e);
    await e.casos.custodia.disputaResuelta(disputaResuelta(SUB_B, 'a_favor_comprador'));

    expect(await e.casos.ejecutor.ejecutarPendientes()).toEqual({ ejecutadas: 0, fallidas: 1 });
    const [fallida] = await e.almacen.ejecutar((tx) => tx.compensaciones.listar('PENDIENTE'));
    expect(fallida).toMatchObject({ intentos: 1, idempotencyKey: `reembolso:${SUB_B}` });
    expect(fallida.ultimoError).toContain('falla simulada');

    expect(await e.casos.ejecutor.ejecutarPendientes()).toEqual({ ejecutadas: 1, fallidas: 0 });
    // Ejecutar de nuevo la misma compensación (p. ej. dos tareas a la vez) no duplica nada
    expect(await e.casos.ejecutor.ejecutar(fallida)).toBe(true);
    expect(e.pasarela.reembolsos.size).toBe(1);
    expect(e.almacen.saldo(CUENTA_REEMBOLSOS)).toBe(5000);
    expect(e.almacen.eventosDeTipo('ReembolsoEmitido')).toHaveLength(1);
  });

  it('queda FALLIDA y deja de reintentar al llegar al máximo de intentos', async () => {
    const e = crearEntorno({ fallarReembolsos: 10 });
    await pedidoPagado(e);
    await e.casos.custodia.pedidoCancelado(pedidoCancelado());
    for (let i = 0; i < 4; i++) await e.casos.ejecutor.ejecutarPendientes();
    const fallidas = await e.almacen.ejecutar((tx) => tx.compensaciones.listar('FALLIDA'));
    expect(fallidas.length).toBeGreaterThan(0);
    expect(fallidas.every((c) => c.intentos === 3)).toBe(true);
    const pendientes = await e.almacen.ejecutar((tx) => tx.compensaciones.listar('PENDIENTE'));
    expect(pendientes).toHaveLength(0);
  });

  it('cancelación tras liberar y liquidar: ajuste negativo descontado en la siguiente liquidación', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const entregadoEn = new Date('2026-11-01T10:00:00Z');
    await e.casos.custodia.entregaConfirmada(entrega(SUB_A, entregadoEn));
    await new LiberarFondos(e.almacen).ejecutar(new Date(entregadoEn.getTime() + 8 * DIA));
    const primera = await new LiquidarVendedores(e.almacen).ejecutar();
    expect(primera.liquidacion.detalles).toEqual([{ vendedorId: VEND_A, montoCentimos: 9000 }]);

    // Disputa tardía resuelta a favor del comprador: el vendedor ya cobró
    await e.casos.custodia.disputaResuelta(disputaResuelta(SUB_A, 'a_favor_comprador'));
    await e.casos.ejecutor.ejecutarPendientes();
    expect(e.almacen.eventosDeTipo('ReembolsoEmitido')[0].datos).toMatchObject({
      ajusteLiquidacion: true,
    });
    expect(e.almacen.saldo(cuentaVendedor(VEND_A))).toBe(-9000);
    expect(e.almacen.saldo(CUENTA_COMISIONES)).toBe(0); // Qhatu devuelve su comisión

    // La siguiente liquidación no transfiere nada y arrastra el saldo negativo
    const segunda = await new LiquidarVendedores(e.almacen).ejecutar();
    expect(segunda.liquidacion.detalles).toEqual([]);
    expect(segunda.saldosNegativos).toBe(1);
  });
});
