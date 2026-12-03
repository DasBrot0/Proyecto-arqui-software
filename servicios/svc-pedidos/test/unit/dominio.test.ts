import { describe, expect, it } from 'vitest';
import { aCentimos, aSoles } from '../../src/dominio/dinero';
import {
  ConflictoError,
  ServicioNoDisponibleError,
  SolicitudInvalidaError,
} from '../../src/dominio/errores';
import { crearEvento } from '../../src/dominio/eventos';
import { MaquinaEstados } from '../../src/dominio/estados';
import { COMPRADOR, OTRO, PROD_1, PROD_2, SOLICITUD, VENDEDOR_A, crearEntorno } from '../dobles';

it('rechaza productos repetidos antes de iniciar el cobro', async () => {
  const { checkout, cobros } = crearEntorno();
  const item = SOLICITUD.items[0];
  await expect(checkout.ejecutar({ ...SOLICITUD, items: [item, item] })).rejects.toThrow(
    SolicitudInvalidaError,
  );
  expect(cobros.solicitudes).toHaveLength(0);
});

describe('dinero', () => {
  it('convierte entre soles y céntimos sin errores de redondeo', () => {
    expect(aCentimos('59.90')).toBe(5990);
    expect(aCentimos('10')).toBe(1000);
    expect(aCentimos('0.5')).toBe(50);
    expect(aCentimos(12.5)).toBe(1250);
    expect(aSoles(5990)).toBe('59.90');
    expect(aSoles(5)).toBe('0.05');
  });

  it('rechaza montos inválidos', () => {
    expect(() => aCentimos('-1')).toThrow(RangeError);
    expect(() => aCentimos('1.234')).toThrow(RangeError);
    expect(() => aSoles(-1)).toThrow(RangeError);
  });
});

describe('MaquinaEstados', () => {
  const maquina = new MaquinaEstados();
  it('permite solo las transiciones de la tabla', () => {
    expect(maquina.permite('pedido', 'pendiente_pago', 'pagado')).toBe(true);
    expect(maquina.permite('pedido', 'entregado', 'pendiente_pago')).toBe(false);
    expect(() => maquina.validar('subpedido', 'entregado', 'enviado')).toThrow(ConflictoError);
  });
});

describe('Checkout', () => {
  it('recalcula el precio, divide por vendedor, cotiza e inicia el cobro', async () => {
    const { checkout, cobros } = crearEntorno();
    const { pedido, cobro, repetido } = await checkout.ejecutar(SOLICITUD);
    expect(repetido).toBe(false);
    expect(pedido.subpedidos).toHaveLength(2);
    // 2 x 59.90 + 1 x 120.00 + 2 envíos de 12.50
    expect(pedido.subtotalCentimos).toBe(23980);
    expect(pedido.totalCentimos).toBe(23980 + 2500);
    expect(cobro?.estado).toBe('pendiente');
    expect(cobros.solicitudes[0]).toMatchObject({ pedidoId: pedido.id, montoCentimos: 26480 });
    expect(cobros.solicitudes[0].subpedidos).toHaveLength(2);
    expect(pedido.cobroId).toBeDefined();
  });

  it('con la misma Idempotency-Key devuelve el mismo pedido sin cobrar dos veces', async () => {
    const { checkout, cobros } = crearEntorno();
    const primero = await checkout.ejecutar(SOLICITUD);
    const segundo = await checkout.ejecutar(SOLICITUD);
    expect(segundo.repetido).toBe(true);
    expect(segundo.pedido.id).toBe(primero.pedido.id);
    expect(cobros.solicitudes).toHaveLength(1);
  });

  it('rechaza un precio manipulado por el cliente (ESC-PED-05)', async () => {
    const { checkout } = crearEntorno();
    await expect(
      checkout.ejecutar({
        ...SOLICITUD,
        items: [{ productoId: PROD_1, cantidad: 1, precio: '1.00' }],
      }),
    ).rejects.toThrow(ConflictoError);
  });

  it('rechaza stock insuficiente o productos no disponibles', async () => {
    const { checkout, catalogo } = crearEntorno();
    await expect(
      checkout.ejecutar({ ...SOLICITUD, items: [{ productoId: PROD_2, cantidad: 5 }] }),
    ).rejects.toThrow(/Stock insuficiente/);
    catalogo.precios[0].estado = 'no_disponible';
    await expect(
      checkout.ejecutar({ ...SOLICITUD, items: [{ productoId: PROD_1, cantidad: 1 }] }),
    ).rejects.toThrow(/no está disponible/);
  });

  it('valida la solicitud', async () => {
    const { checkout } = crearEntorno();
    await expect(checkout.ejecutar({ ...SOLICITUD, idempotencyKey: '' })).rejects.toThrow(
      SolicitudInvalidaError,
    );
    await expect(checkout.ejecutar({ ...SOLICITUD, contacto: {} })).rejects.toThrow(
      SolicitudInvalidaError,
    );
    await expect(checkout.ejecutar({ ...SOLICITUD, items: [] })).rejects.toThrow(
      SolicitudInvalidaError,
    );
  });

  it('usa el carrito guardado y lo vacía al terminar', async () => {
    const { checkout, carritos } = crearEntorno();
    await carritos.poner(COMPRADOR, PROD_1, 1);
    const { pedido } = await checkout.ejecutar({ ...SOLICITUD, items: undefined });
    expect(pedido.subpedidos[0].vendedorId).toBe(VENDEDOR_A);
    expect(await carritos.obtener(COMPRADOR)).toEqual([]);
  });

  it('si Pagos falla, el pedido queda pendiente y el reintento inicia el cobro', async () => {
    const { checkout, cobros } = crearEntorno();
    cobros.fallar = true;
    await expect(checkout.ejecutar(SOLICITUD)).rejects.toThrow(ServicioNoDisponibleError);
    cobros.fallar = false;
    const reintento = await checkout.ejecutar(SOLICITUD);
    expect(reintento.repetido).toBe(true);
    expect(reintento.cobro?.cobroId).toBeDefined();
  });
});

describe('SagaCompra', () => {
  async function pedidoCreado() {
    const entorno = crearEntorno();
    const { pedido } = await entorno.checkout.ejecutar(SOLICITUD);
    return { ...entorno, pedido };
  }

  const pagoConfirmado = (pedidoId: string) =>
    crearEvento(
      'PagoConfirmado',
      'svc-pagos',
      {
        pagoId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        pedidoId,
        monto: '264.80',
        moneda: 'PEN',
        confirmadoEn: new Date().toISOString(),
      },
      `PED-${pedidoId}`,
    );

  it('confirma el pedido una sola vez y publica SubpedidoCreado por subpedido (ESC-PED-07)', async () => {
    const { saga, almacen, pedido } = await pedidoCreado();
    const evento = pagoConfirmado(pedido.id);
    await saga.alConfirmarPago(evento);
    await saga.alConfirmarPago(evento); // duplicado
    await saga.alConfirmarPago(pagoConfirmado(pedido.id)); // otro eventId, mismo pago
    expect((await almacen.obtener(pedido.id))?.estado).toBe('pagado');
    const creados = almacen.eventosDeTipo('SubpedidoCreado');
    expect(creados).toHaveLength(2);
    expect(creados[0].datos).toMatchObject({ compradorId: COMPRADOR, pedidoId: pedido.id });
  });

  it('un pago rechazado cancela el pedido y publica PedidoCancelado', async () => {
    const { saga, almacen, pedido } = await pedidoCreado();
    await saga.alRechazarPago(
      crearEvento(
        'PagoRechazado',
        'svc-pagos',
        { pagoId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', pedidoId: pedido.id, motivo: 'fondos' },
        'c',
      ),
    );
    const p = await almacen.obtener(pedido.id);
    expect(p?.estado).toBe('cancelado');
    expect(p?.subpedidos.every((s) => s.estado === 'cancelado')).toBe(true);
    expect(almacen.eventosDeTipo('PedidoCancelado')).toHaveLength(1);
  });

  it('las entregas de todos los subpedidos marcan el pedido como entregado', async () => {
    const { saga, almacen, pedido } = await pedidoCreado();
    await saga.alConfirmarPago(pagoConfirmado(pedido.id));
    await saga.marcarListo(pedido.subpedidos[0].vendedorId, pedido.subpedidos[0].id);
    for (const sp of pedido.subpedidos) {
      await saga.alConfirmarEntrega(
        crearEvento(
          'EntregaConfirmada',
          'svc-logistica',
          {
            subpedidoId: sp.id,
            pedidoId: pedido.id,
            vendedorId: sp.vendedorId,
            entregadoEn: new Date().toISOString(),
            evidencia: { tipo: 'codigo', ref: '1234' },
          },
          'c',
        ),
      );
    }
    const p = await almacen.obtener(pedido.id);
    expect(p?.estado).toBe('entregado');
    expect(almacen.historial.some((h) => h.motivo === 'ListoDespacho')).toBe(true);
  });

  it('el comprador cancela antes del despacho y luego recibe el reembolso', async () => {
    const { saga, almacen, pedido } = await pedidoCreado();
    await saga.alConfirmarPago(pagoConfirmado(pedido.id));
    await expect(saga.cancelarPorComprador(OTRO, pedido.id)).rejects.toThrow('no encontrado');
    await saga.cancelarPorComprador(COMPRADOR, pedido.id);
    expect(almacen.eventosDeTipo('PedidoCancelado')[0].datos).toMatchObject({
      motivo: 'cancelado_por_comprador',
    });
    for (const sp of pedido.subpedidos) {
      await saga.alEmitirReembolso(
        crearEvento(
          'ReembolsoEmitido',
          'svc-pagos',
          {
            reembolsoId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            pedidoId: pedido.id,
            subpedidoId: sp.id,
            monto: '10.00',
            moneda: 'PEN',
            motivo: 'pedido_cancelado',
            emitidoEn: new Date().toISOString(),
          },
          'c',
        ),
      );
    }
    expect((await almacen.obtener(pedido.id))?.estado).toBe('reembolsado');
  });

  describe('disputas', () => {
    const DISPUTA = '44444444-4444-4444-8444-444444444444';

    async function subpedidoEntregado() {
      const entorno = await pedidoCreado();
      await entorno.saga.alConfirmarPago(pagoConfirmado(entorno.pedido.id));
      const sp = entorno.pedido.subpedidos[0];
      await entorno.saga.alConfirmarEntrega(
        crearEvento(
          'EntregaConfirmada',
          'svc-logistica',
          {
            subpedidoId: sp.id,
            pedidoId: entorno.pedido.id,
            vendedorId: sp.vendedorId,
            entregadoEn: new Date().toISOString(),
            evidencia: { tipo: 'codigo', ref: '1234' },
          },
          'c',
        ),
      );
      return { ...entorno, sp };
    }

    const disputaAbierta = (subpedidoId: string) =>
      crearEvento(
        'DisputaAbierta',
        'svc-vendedores',
        {
          disputaId: DISPUTA,
          subpedidoId,
          vendedorId: VENDEDOR_A,
          motivo: 'Producto dañado',
          abiertaEn: new Date().toISOString(),
        },
        'c',
      );

    const disputaResuelta = (subpedidoId: string, resolucion: string) =>
      crearEvento(
        'DisputaResuelta',
        'svc-vendedores',
        { disputaId: DISPUTA, subpedidoId, vendedorId: VENDEDOR_A, resolucion },
        'c',
      );

    it('DisputaAbierta pasa el subpedido a en_disputa una sola vez', async () => {
      const { saga, almacen, sp } = await subpedidoEntregado();
      const evento = disputaAbierta(sp.id);
      await saga.alAbrirDisputa(evento);
      await saga.alAbrirDisputa(evento); // duplicado
      expect((await almacen.obtenerSubpedido(sp.id))?.estado).toBe('en_disputa');
      expect(almacen.historial.filter((h) => h.motivo === 'DisputaAbierta')).toHaveLength(1);
    });

    it('a favor del vendedor el subpedido vuelve a entregado', async () => {
      const { saga, almacen, sp } = await subpedidoEntregado();
      await saga.alAbrirDisputa(disputaAbierta(sp.id));
      await saga.alResolverDisputa(disputaResuelta(sp.id, 'a_favor_vendedor'));
      expect((await almacen.obtenerSubpedido(sp.id))?.estado).toBe('entregado');
    });

    it('a favor del comprador espera el reembolso y luego queda reembolsado', async () => {
      const { saga, almacen, sp, pedido } = await subpedidoEntregado();
      await saga.alAbrirDisputa(disputaAbierta(sp.id));
      await saga.alResolverDisputa(disputaResuelta(sp.id, 'a_favor_comprador'));
      expect((await almacen.obtenerSubpedido(sp.id))?.estado).toBe('en_disputa');
      await saga.alEmitirReembolso(
        crearEvento(
          'ReembolsoEmitido',
          'svc-pagos',
          {
            reembolsoId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            pedidoId: pedido.id,
            subpedidoId: sp.id,
            monto: '10.00',
            moneda: 'PEN',
            motivo: 'disputa_a_favor_comprador',
            emitidoEn: new Date().toISOString(),
          },
          'c',
        ),
      );
      expect((await almacen.obtenerSubpedido(sp.id))?.estado).toBe('reembolsado');
    });

    it('un pedido con un subpedido en disputa no se puede cancelar', async () => {
      const { saga, sp } = await subpedidoEntregado();
      await saga.alAbrirDisputa(disputaAbierta(sp.id));
      await expect(saga.cancelarPorComprador(COMPRADOR, sp.pedidoId)).rejects.toThrow(
        ConflictoError,
      );
    });

    it('si el subpedido no existe, falla para reintentar', async () => {
      const { saga } = crearEntorno();
      await expect(
        saga.alAbrirDisputa(disputaAbierta('99999999-9999-4999-8999-999999999999')),
      ).rejects.toThrow('no encontrado');
    });
  });

  it('no permite cancelar un pedido despachado', async () => {
    const { saga, pedido } = await pedidoCreado();
    await saga.alConfirmarPago(pagoConfirmado(pedido.id));
    const sp = pedido.subpedidos[0];
    await saga.marcarListo(sp.vendedorId, sp.id);
    await expect(saga.cancelarPorComprador(COMPRADOR, pedido.id)).rejects.toThrow(ConflictoError);
    await expect(saga.marcarListo(OTRO, sp.id)).rejects.toThrow('no encontrado');
  });

  it('si el pedido aún no existe, falla y deshace el registro del evento para reintentar', async () => {
    const { saga, almacen } = crearEntorno();
    const evento = pagoConfirmado('99999999-9999-4999-8999-999999999999');
    await expect(saga.alConfirmarPago(evento)).rejects.toThrow('no encontrado');
    expect(almacen.procesados.has(evento.eventId)).toBe(false);
  });
});

describe('CasosUsoCarrito', () => {
  it('agrega, agrupa por vendedor y quita productos', async () => {
    const { carrito } = crearEntorno();
    await carrito.poner(COMPRADOR, PROD_1, 2);
    await carrito.poner(COMPRADOR, '33333333-3333-4333-8333-333333333333', 1);
    const vista = await carrito.ver(COMPRADOR);
    expect(vista.grupos).toHaveLength(2);
    await carrito.quitar(COMPRADOR, PROD_1);
    expect((await carrito.ver(COMPRADOR)).items).toHaveLength(1);
    await carrito.vaciar(COMPRADOR);
    expect((await carrito.ver(COMPRADOR)).grupos).toEqual([]);
  });

  it('valida producto y cantidad', async () => {
    const { carrito } = crearEntorno();
    await expect(carrito.poner(COMPRADOR, 'x', 1)).rejects.toThrow(SolicitudInvalidaError);
    await expect(carrito.poner(COMPRADOR, PROD_1, 0)).rejects.toThrow(SolicitudInvalidaError);
  });
});
