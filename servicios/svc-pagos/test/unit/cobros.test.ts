import { describe, expect, it } from 'vitest';
import { IniciarCobro, VerificarCobrosPendientes } from '../../src/dominio/casos-uso/cobros';
import { ConflictoError, NoEncontradoError } from '../../src/dominio/errores';
import { CUENTA_CUSTODIA, CUENTA_PASARELA } from '../../src/dominio/libro-mayor';
import type { PasarelaPagos } from '../../src/dominio/puertos';
import { crearEntorno, cuerpoCobro, PEDIDO, PROD_1, PROD_2, SUB_A } from '../utilidades';

describe('IniciarCobro', () => {
  it('crea el cobro pendiente con una retención por subpedido y lo registra en la pasarela', async () => {
    const { almacen, casos } = crearEntorno();
    const { cobro, nuevo } = await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    expect(nuevo).toBe(true);
    expect(cobro.estado).toBe('pendiente');
    expect(cobro.urlPago).toContain('sim-');
    const retenciones = await almacen.ejecutar((tx) => tx.retenciones.porCobro(cobro.id));
    expect(retenciones.map((r) => [r.estado, r.montoCentimos, r.tasaComision])).toEqual([
      ['PENDIENTE_PAGO', 10000, 0.1],
      ['PENDIENTE_PAGO', 5000, 0.1],
    ]);
  });

  it('con la misma Idempotency-Key y el mismo contenido devuelve el mismo cobro', async () => {
    const { casos, pasarela } = crearEntorno();
    const a = await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    const b = await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    expect(b.nuevo).toBe(false);
    expect(b.cobro.id).toBe(a.cobro.id);
    expect(pasarela.cobros.size).toBe(1); // un solo cargo
  });

  it('con la misma clave y otro contenido responde conflicto', async () => {
    const { casos } = crearEntorno();
    await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    const otro = { ...cuerpoCobro(), compradorId: undefined };
    await expect(casos.iniciarCobro.ejecutar(PEDIDO, otro)).rejects.toThrow(ConflictoError);
  });

  it('usa la tasa vigente de la tabla de comisiones al crear el pedido', async () => {
    const { almacen, casos } = crearEntorno();
    almacen.agregarComision('general', 0.08, new Date('2026-01-01'));
    almacen.agregarComision('general', 0.12, new Date('2099-01-01')); // aún no vigente
    const { cobro } = await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    const [r] = await almacen.ejecutar((tx) => tx.retenciones.porCobro(cobro.id));
    expect(r.tasaComision).toBe(0.08);
  });

  it('si la pasarela no responde a tiempo deja el cobro pendiente y el verificador lo retoma', async () => {
    const { almacen, pasarela, casos } = crearEntorno();
    const lenta: PasarelaPagos = {
      ...pasarela,
      nombre: 'lenta',
      crearCobro: () => new Promise(() => undefined),
      consultarEstado: (r) => pasarela.consultarEstado(r),
      reembolsar: (s) => pasarela.reembolsar(s),
      obtenerReporte: (d, h) => pasarela.obtenerReporte(d, h),
    };
    const iniciar = new IniciarCobro(almacen, lenta, 0.1, 10);
    const { cobro } = await iniciar.ejecutar(PEDIDO, cuerpoCobro());
    expect(cobro.referenciaPasarela).toBeNull();

    // El verificador vuelve a registrar el cobro (misma clave) y luego confirma su estado
    const verificar = new VerificarCobrosPendientes(
      almacen,
      casos.iniciarCobro,
      casos.confirmarPago,
      0,
    );
    expect(await verificar.ejecutar()).toEqual({ revisados: 1, errores: 0 });
    expect(await verificar.ejecutar()).toEqual({ revisados: 1, errores: 0 });
    const final = await almacen.ejecutar((tx) => tx.cobros.buscarPorId(cobro.id));
    expect(final?.estado).toBe('confirmado');
  });
});

describe('ConfirmarPago (webhook + consulta a la pasarela)', () => {
  it('confirma una sola vez, retiene los fondos y publica PagoConfirmado con los ítems', async () => {
    const { almacen, casos } = crearEntorno();
    const { cobro } = await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    const ref = `sim-${PEDIDO}`;
    expect(await casos.confirmarPago.desdePasarela(ref)).toBe('confirmado');
    expect(await casos.confirmarPago.desdePasarela(ref)).toBe('confirmado'); // duplicado

    const eventos = almacen.eventosDeTipo('PagoConfirmado');
    expect(eventos).toHaveLength(1);
    expect(eventos[0].datos).toMatchObject({
      pagoId: cobro.id,
      pedidoId: PEDIDO,
      monto: '150.00',
      moneda: 'PEN',
      items: [
        { productoId: PROD_1, cantidad: 3 },
        { productoId: PROD_2, cantidad: 1 },
      ],
    });
    // vendedorIds (opcional): un vendedor por subpedido, sin repetir
    const vendedorIds = (eventos[0].datos as { vendedorIds: string[] }).vendedorIds;
    expect(vendedorIds.length).toBeGreaterThan(0);
    expect(new Set(vendedorIds).size).toBe(vendedorIds.length);
    const r = await almacen.ejecutar((tx) => tx.retenciones.porSubpedido(SUB_A));
    expect(r?.estado).toBe('RETENIDA');
    expect(almacen.saldo(CUENTA_CUSTODIA)).toBe(15000);
    expect(almacen.saldo(CUENTA_PASARELA)).toBe(-15000);
  });

  it('publica PagoRechazado y cancela las retenciones si la pasarela rechaza', async () => {
    const { almacen, pasarela, casos } = crearEntorno();
    await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    pasarela.resultado = 'rechazado';
    expect(await casos.confirmarPago.desdePasarela(`sim-${PEDIDO}`)).toBe('rechazado');
    expect(almacen.eventosDeTipo('PagoRechazado')[0].datos).toMatchObject({
      pedidoId: PEDIDO,
      motivo: 'fondos insuficientes (simulado)',
    });
    const r = await almacen.ejecutar((tx) => tx.retenciones.porSubpedido(SUB_A));
    expect(r?.estado).toBe('CANCELADA');
    expect(almacen.saldo(CUENTA_CUSTODIA)).toBe(0);
  });

  it('no cambia nada mientras la pasarela informa pendiente', async () => {
    const { almacen, pasarela, casos } = crearEntorno();
    await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    pasarela.resultado = 'pendiente';
    expect(await casos.confirmarPago.desdePasarela(`sim-${PEDIDO}`)).toBe('pendiente');
    expect(almacen.outbox).toHaveLength(0);
  });

  it('rechaza si el monto informado por la pasarela no coincide', async () => {
    const { almacen, pasarela, casos } = crearEntorno();
    await casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
    pasarela.cobros.get(`sim-${PEDIDO}`)!.montoCentimos = 100;
    expect(await casos.confirmarPago.desdePasarela(`sim-${PEDIDO}`)).toBe('rechazado');
    expect(almacen.eventosDeTipo('PagoRechazado')[0].datos).toMatchObject({
      motivo: 'monto no coincide',
    });
  });

  it('responde no encontrado ante una referencia desconocida', async () => {
    const { casos } = crearEntorno();
    await expect(casos.confirmarPago.desdePasarela('sim-x')).rejects.toThrow(NoEncontradoError);
  });
});
