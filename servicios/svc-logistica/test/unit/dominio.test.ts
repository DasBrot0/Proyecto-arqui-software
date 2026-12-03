import { describe, expect, it } from 'vitest';
import {
  NoEncontradoError,
  ReglaNegocioError,
  SolicitudInvalidaError,
} from '../../src/dominio/errores';
import { contarUnidades } from '../../src/dominio/cotizacion';
import { esEstadoComun, leerEvidencia, leerFecha } from '../../src/dominio/envios';
import {
  aSoles,
  calcularCosto,
  esTransicionPermitida,
  normalizarDistrito,
} from '../../src/dominio/modelo';
import { entorno, pedidoCancelado, subpedidoCreado } from './ayudas';

const EVIDENCIA = { tipo: 'foto', ref: 's3://qhatu-couriers/entrega.jpg' };

describe('Modelo común', () => {
  it('normaliza distritos, calcula costos y valida transiciones', () => {
    expect(normalizarDistrito('  San  Isidro ')).toBe('san isidro');
    expect(normalizarDistrito('Santiago de Surco')).toBe('santiago de surco');
    expect(normalizarDistrito('ÁTE')).toBe('ate');
    expect(calcularCosto({ tarifaBase: 1000, tarifaKgAdicional: 200 }, 3)).toBe(1400);
    expect(aSoles(1250)).toBe('12.50');
    expect(esTransicionPermitida('EN_REPARTO', 'ENTREGADO')).toBe(true);
    expect(esTransicionPermitida('ENTREGADO', 'EN_TRANSITO')).toBe(false);
    expect(esEstadoComun('ENTREGADO')).toBe(true);
    expect(esEstadoComun('DELIVERED')).toBe(false);
  });

  it('valida fechas, evidencias y cantidades', () => {
    expect(() => leerFecha('ayer')).toThrow(SolicitudInvalidaError);
    expect(() => leerFecha(1)).toThrow(SolicitudInvalidaError);
    expect(leerEvidencia(undefined)).toBeUndefined();
    expect(() => leerEvidencia({ tipo: 'video', ref: 'x' })).toThrow(SolicitudInvalidaError);
    expect(() => contarUnidades([])).toThrow(SolicitudInvalidaError);
    expect(() => contarUnidades([{ cantidad: 0 }])).toThrow(SolicitudInvalidaError);
  });
});

describe('Cotizador', () => {
  it('elige la tarifa más barata de los couriers con cobertura en ambos distritos', async () => {
    const { cotizacion } = entorno();
    const r = await cotizacion.cotizar({
      distritoOrigen: 'Miraflores',
      distritoDestino: 'San Isidro',
      items: [{ productoId: 'x', cantidad: 1 }],
    });
    expect(r).toEqual({
      costo: '9.00',
      moneda: 'PEN',
      plazoDias: 3,
      courierId: 'courier-provincia',
    });
    // Con 6 unidades conviene el de menor adicional por kg
    const pesado = await cotizacion.cotizar({
      distritoOrigen: 'Miraflores',
      distritoDestino: 'San Isidro',
      items: [{ cantidad: 6 }],
    });
    expect(pesado).toMatchObject({ costo: '19.50', courierId: 'courier-andino' });
  });

  it('usa la tarifa de respaldo sin cobertura y responde error si tampoco hay respaldo', async () => {
    const { cotizacion } = entorno();
    expect(
      await cotizacion.cotizar({
        distritoOrigen: 'Lince',
        distritoDestino: 'Arequipa',
        items: [{ cantidad: 1 }],
      }),
    ).toEqual({ costo: '25.00', moneda: 'PEN', plazoDias: 5, courierId: null });
    await expect(
      cotizacion.cotizar({
        distritoOrigen: 'Lince',
        distritoDestino: 'Cusco',
        items: [{ cantidad: 1 }],
      }),
    ).rejects.toThrow(ReglaNegocioError);
  });
});

describe('Envíos: asignación, estados y EntregaConfirmada', () => {
  it('SubpedidoCreado crea el envío una sola vez y genera la guía con el courier más barato', async () => {
    const e = entorno();
    const evento = subpedidoCreado('Miraflores');
    const envio = await e.envios.alCrearSubpedido(evento);
    expect(envio).toMatchObject({ estado: 'GUIA_GENERADA', courierId: 'courier-provincia' });
    expect(envio!.guia).toMatch(/^ARC-/);
    expect(envio!.direccionCifrada).not.toContain('Larco');
    expect(await e.envios.alCrearSubpedido(evento)).toBeNull(); // duplicado
    expect(e.almacen.estado.envios.size).toBe(1);
  });

  it('si el courier de API falla, reasigna al siguiente (interruptor por courier)', async () => {
    const e = entorno(100);
    // Sin courier-provincia, el más barato es courier-rapido, que está caído
    e.almacen.estado.couriers.get('courier-provincia')!.activo = false;
    const envio = await e.envios.alCrearSubpedido(subpedidoCreado('Lince'));
    expect(envio).toMatchObject({ estado: 'GUIA_GENERADA', courierId: 'courier-andino' });
    expect(e.fachada.estaAbierto('courier-rapido')).toBe(true);
  });

  it('si ningún courier responde queda CREADO y se reintenta después', async () => {
    const e = entorno(100);
    e.almacen.estado.couriers.get('courier-andino')!.activo = false;
    e.almacen.estado.couriers.get('courier-provincia')!.activo = false;
    const envio = await e.envios.alCrearSubpedido(subpedidoCreado('Lince'));
    expect(envio!.estado).toBe('CREADO');
    e.almacen.estado.couriers.get('courier-andino')!.activo = true;
    expect(await e.envios.reintentarPendientes()).toBe(1);
  });

  it('aplica estados en orden, ignora duplicados/tardíos y publica EntregaConfirmada una vez', async () => {
    const e = entorno();
    const evento = subpedidoCreado('San Isidro');
    e.almacen.estado.couriers.get('courier-provincia')!.activo = false;
    const envio = (await e.envios.alCrearSubpedido(evento))!;
    expect(envio.courierId).toBe('courier-rapido');
    const guia = envio.guia!;
    const webhook = (estado: string, extra: Record<string, unknown> = {}) =>
      e.envios.registrarEstadoWebhook('courier-rapido', {
        guia,
        estado,
        fecha: new Date().toISOString(),
        ...extra,
      });
    expect(await webhook('PICKED_UP')).toBe('aplicado');
    expect(await webhook('IN_TRANSIT')).toBe('aplicado');
    await expect(webhook('DELIVERED')).rejects.toThrow(ReglaNegocioError); // sin evidencia
    expect(await webhook('DELIVERED', { evidencia: EVIDENCIA })).toBe('aplicado');
    expect(await webhook('DELIVERED', { evidencia: EVIDENCIA })).toBe('ignorado');
    expect(await webhook('IN_TRANSIT')).toBe('ignorado'); // tardío: no retrocede
    await expect(webhook('UNKNOWN')).rejects.toThrow(ReglaNegocioError);

    const entregas = e.almacen.eventos.filter((ev) => ev.tipo === 'EntregaConfirmada');
    expect(entregas).toHaveLength(1);
    expect(entregas[0].datos).toMatchObject({
      subpedidoId: evento.datos.subpedidoId,
      compradorId: evento.datos.compradorId,
      evidencia: EVIDENCIA,
    });

    const comprador = { id: evento.datos.compradorId as string, rol: 'usuario' };
    const seguimiento = await e.envios.seguimiento(comprador, envio.subpedidoId);
    expect(seguimiento.estado).toBe('ENTREGADO');
    expect(seguimiento.historial.map((h) => h.estado)).toEqual([
      'CREADO',
      'GUIA_GENERADA',
      'RECOGIDO',
      'EN_TRANSITO',
      'ENTREGADO',
    ]);
    await expect(
      e.envios.seguimiento({ id: 'otro', rol: 'usuario' }, envio.subpedidoId),
    ).rejects.toThrow(NoEncontradoError);
  });

  it('rechaza webhooks de couriers inexistentes o integrados por archivo', async () => {
    const e = entorno();
    await expect(e.envios.registrarEstadoWebhook('nadie', {})).rejects.toThrow(NoEncontradoError);
    await expect(
      e.envios.registrarEstadoWebhook('courier-provincia', { guia: 'x', estado: '40' }),
    ).rejects.toThrow(ReglaNegocioError);
    await expect(
      e.envios.aplicarEstado({
        courierId: 'courier-rapido',
        guia: 'NO-EXISTE',
        estado: 'RECOGIDO',
        estadoOriginal: null,
        fecha: new Date(),
      }),
    ).rejects.toThrow(NoEncontradoError);
  });

  it('PedidoCancelado anula los envíos no recogidos y avisa al courier (idempotente)', async () => {
    const e = entorno();
    e.almacen.estado.couriers.get('courier-provincia')!.activo = false;
    const evento = subpedidoCreado('Lince');
    const envio = (await e.envios.alCrearSubpedido(evento))!;
    const cancelacion = pedidoCancelado(envio.pedidoId);
    const anulados = await e.envios.alCancelarPedido(cancelacion);
    expect(anulados.map((a) => a.estado)).toEqual(['ANULADO']);
    expect(e.rapido.anuladas).toEqual([envio.guia]);
    expect(await e.envios.alCancelarPedido(cancelacion)).toEqual([]);
  });

  it('no anula envíos ya recogidos (requieren devolución)', async () => {
    const e = entorno();
    const envio = (await e.envios.alCrearSubpedido(subpedidoCreado('Ate')))!;
    await e.envios.aplicarEstado({
      courierId: envio.courierId!,
      guia: envio.guia!,
      estado: 'RECOGIDO',
      estadoOriginal: '10',
      fecha: new Date(),
    });
    expect(await e.envios.alCancelarPedido(pedidoCancelado(envio.pedidoId))).toEqual([]);
  });
});

describe('ESC-LOG-01: interruptor por courier con los valores de ADR-LOG-05', () => {
  it('tras 5 fallas abre el circuito, deja de llamar al courier caído y reasigna (0 sin guía)', async () => {
    // Valores de producción: 5 s, 50% de fallas, al menos 5 llamadas, prueba a los 60 s
    const e = entorno(0, 100, 'produccion');
    await e.envios.cambiarModoIntegracion('courier-provincia', 'API');
    const envios = [];
    for (let i = 0; i < 7; i++)
      envios.push(await e.envios.alCrearSubpedido(subpedidoCreado('Lince')));
    // Todos obtienen guía con el siguiente courier más barato: 0 subpedidos sin despachar
    expect(envios.every((v) => v!.estado === 'GUIA_GENERADA')).toBe(true);
    expect(new Set(envios.map((v) => v!.courierId))).toEqual(new Set(['courier-rapido']));
    // Abierto el circuito, las llamadas 6 y 7 fallan rápido sin llegar al courier
    expect(e.fachada.estaAbierto('courier-provincia')).toBe(true);
    expect(e.provincia.llamadas).toBe(5);
    const { registro } = await import('../../src/observabilidad/metricas');
    expect(await registro.metrics()).toMatch(
      /courier_interruptor_abierto\{[^}]*courier="courier-provincia"[^}]*\} 1/,
    );
  });
});

describe('ESC-LOG-07: cada courier informa con su propio formato', () => {
  it('el adaptador de Andino lee su JSON y el estado se registra igual que los demás', async () => {
    const e = entorno();
    e.almacen.estado.couriers.get('courier-provincia')!.activo = false;
    e.almacen.estado.couriers.get('courier-rapido')!.activo = false;
    const envio = (await e.envios.alCrearSubpedido(subpedidoCreado('Lince')))!;
    expect(envio.courierId).toBe('courier-andino');
    const andino = (situacion: string, extra: Record<string, unknown> = {}) =>
      e.envios.registrarEstadoWebhook('courier-andino', {
        numero_guia: envio.guia,
        situacion,
        fecha_hora: new Date().toISOString(),
        ...extra,
      });
    expect(await andino('EN_RUTA')).toBe('aplicado');
    expect(await andino('ENTREGADO', { prueba: { clase: 'FIRMA', enlace: 'firma-123' } })).toBe(
      'aplicado',
    );
    // El formato estándar no sirve para Andino: su adaptador exige sus campos
    await expect(
      e.envios.registrarEstadoWebhook('courier-andino', { guia: envio.guia, estado: 'ENTREGADO' }),
    ).rejects.toThrow(SolicitudInvalidaError);
    const entrega = e.almacen.eventos.find((ev) => ev.tipo === 'EntregaConfirmada')!;
    expect(entrega.datos).toMatchObject({ evidencia: { tipo: 'firma', ref: 'firma-123' } });
  });
});

describe('Strangler Fig: modo de integración por courier', () => {
  it('el coordinador cambia el modo; valores inválidos o couriers inexistentes fallan', async () => {
    const e = entorno();
    const r = await e.envios.cambiarModoIntegracion('courier-provincia', 'API');
    expect(r.modoIntegracion).toBe('API');
    expect((await e.envios.listarCouriers()).every((c) => c.modoIntegracion === 'API')).toBe(true);
    await expect(e.envios.cambiarModoIntegracion('courier-provincia', 'FAX')).rejects.toThrow(
      SolicitudInvalidaError,
    );
    await expect(e.envios.cambiarModoIntegracion('nadie', 'API')).rejects.toThrow(
      NoEncontradoError,
    );
  });
});
