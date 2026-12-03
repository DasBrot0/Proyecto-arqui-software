import { describe, expect, it, vi } from 'vitest';
import { PasarelaSimulada } from '../../src/adaptadores/salida/pasarela/pasarela-simulada';
import {
  ConfirmarPago,
  IniciarCobro,
  VerificarCobrosPendientes,
} from '../../src/dominio/casos-uso/cobros';
import { ConflictoError, NoEncontradoError } from '../../src/dominio/errores';
import { CUENTA_CUSTODIA, CUENTA_PASARELA } from '../../src/dominio/libro-mayor';
import type { ObservadorCobros, PasarelaPagos } from '../../src/dominio/puertos';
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
});

// ESC-PAG-01 / ADR-TAC-PAG-01: tiempo de espera, «sin respuesta» = resultado desconocido y
// reintento SOLO de la consulta de estado; nunca del cargo.
describe('ESC-PAG-01: la pasarela no responde al cargo', () => {
  const T = { tiempoLimiteMs: 30, tiempoRespuestaMs: 10 };
  const V = { antiguedadMs: 0, tiempoMaximoMs: 5 * 60_000 };

  function entornoLento(retrasoCobroMs: number) {
    const e = crearEntorno();
    const pasarela = new PasarelaSimulada({ resultado: 'aprobado', retrasoCobroMs });
    const avisos: string[] = [];
    const observador: ObservadorCobros = {
      sinRespuesta: () => avisos.push('sin_respuesta'),
      resueltoPorConsulta: (_c, estado) => avisos.push(`resuelto_${estado}`),
      revisionManual: () => avisos.push('revision_manual'),
    };
    const confirmar = new ConfirmarPago(e.almacen, pasarela);
    const iniciar = new IniciarCobro(e.almacen, pasarela, 0.1, T, observador);
    const verificar = new VerificarCobrosPendientes(e.almacen, confirmar, V, observador);
    return { ...e, pasarela, iniciar, verificar, avisos };
  }

  it('responde pendiente antes del tiempo de Pedidos y resuelve consultando, con un solo cargo', async () => {
    const e = entornoLento(200); // la pasarela cobra, pero responde después del tiempo de espera
    const inicio = Date.now();
    const { cobro } = await e.iniciar.ejecutar(PEDIDO, cuerpoCobro());
    expect(Date.now() - inicio).toBeLessThan(200); // no espera a la pasarela
    expect(cobro.estado).toBe('pendiente');
    await new Promise((r) => setTimeout(r, 60)); // vence el tiempo de espera del cargo
    expect(e.avisos).toEqual(['sin_respuesta']);
    const sinRef = await e.almacen.ejecutar((tx) => tx.cobros.buscarPorId(cobro.id));
    expect(sinRef?.referenciaPasarela).toBeNull();

    const espia = vi.spyOn(e.pasarela, 'crearCobro');
    expect(await e.verificar.ejecutar()).toMatchObject({ revisados: 1, resueltos: 1, errores: 0 });
    expect(espia).not.toHaveBeenCalled(); // el verificador nunca repite el cargo
    expect(e.pasarela.cargosCreados).toBe(1); // 0 cobros duplicados
    const final = await e.almacen.ejecutar((tx) => tx.cobros.buscarPorId(cobro.id));
    expect(final).toMatchObject({ estado: 'confirmado', referenciaPasarela: `sim-${PEDIDO}` });
    expect(e.almacen.eventosDeTipo('PagoConfirmado')).toHaveLength(1);
    expect(e.avisos).toEqual(['sin_respuesta', 'resuelto_confirmado']);
  });

  it('si la pasarela no registró ningún cargo, rechaza el cobro para que el comprador pague de nuevo', async () => {
    const e = entornoLento(0);
    const caida: PasarelaPagos = Object.assign(Object.create(e.pasarela), {
      crearCobro: () => Promise.reject(new Error('conexión rechazada')),
    });
    const iniciar = new IniciarCobro(e.almacen, caida, 0.1, T);
    const { cobro } = await iniciar.ejecutar(PEDIDO, cuerpoCobro());
    expect(await e.verificar.ejecutar()).toMatchObject({ resueltos: 1 });
    const final = await e.almacen.ejecutar((tx) => tx.cobros.buscarPorId(cobro.id));
    expect(final).toMatchObject({
      estado: 'rechazado',
      motivoRechazo: 'la pasarela no registró el cargo',
    });
    expect(e.pasarela.cargosCreados).toBe(0);
  });

  it('a los 5 min sin estado final pasa a revisión manual y deja de consultarse', async () => {
    const e = entornoLento(0);
    e.pasarela.resultado = 'pendiente';
    const { cobro } = await e.iniciar.ejecutar(PEDIDO, cuerpoCobro());
    expect(await e.verificar.ejecutar()).toMatchObject({ revisados: 1, resueltos: 0 });

    const seisMinDespues = () => new Date(cobro.creadoEn.getTime() + 6 * 60_000);
    const confirmar = new ConfirmarPago(e.almacen, e.pasarela);
    const tarde = new VerificarCobrosPendientes(
      e.almacen,
      confirmar,
      V,
      {
        sinRespuesta: () => undefined,
        resueltoPorConsulta: () => undefined,
        revisionManual: () => e.avisos.push('revision_manual'),
      },
      seisMinDespues,
    );
    expect(await tarde.ejecutar()).toMatchObject({ revisados: 1, enRevisionManual: 1 });
    expect(await tarde.ejecutar()).toMatchObject({ revisados: 0 }); // ya no se consulta
    expect(e.avisos).toContain('revision_manual');
    const final = await e.almacen.ejecutar((tx) => tx.cobros.buscarPorId(cobro.id));
    expect(final?.estado).toBe('pendiente');
    expect(final?.revisionManualDesde).toEqual(seisMinDespues());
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
