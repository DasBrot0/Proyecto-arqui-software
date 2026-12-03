import { afterEach, describe, expect, it, vi } from 'vitest';
import { crearManejadoresPagos } from '../../src/adaptadores/entrada/manejadores-pagos';
import {
  PasarelaMercadoPago,
  traducirEstado,
} from '../../src/adaptadores/salida/pasarela/pasarela-mercadopago';
import { PasarelaSimulada } from '../../src/adaptadores/salida/pasarela/pasarela-simulada';
import { crearPasarela } from '../../src/composicion';
import { leerConfiguracion } from '../../src/config';
import { verificarXSignature } from '../../src/adaptadores/salida/pasarela/x-signature';
import { crearEntorno, disputaResuelta, entrega, pedidoPagado, SUB_A } from '../utilidades';

describe('configuración y selección de la pasarela', () => {
  it('usa valores por defecto y la pasarela simulada', () => {
    const config = leerConfiguracion({});
    expect(config).toMatchObject({ diasPeriodoReclamo: 7, pasarelaAdaptador: 'simulada' });
    expect(crearPasarela(config).nombre).toBe('simulada');
  });

  it('exige el token para Mercado Pago', () => {
    const config = leerConfiguracion({ PASARELA_ADAPTADOR: 'mercadopago' });
    expect(() => crearPasarela(config)).toThrow('MERCADOPAGO_ACCESS_TOKEN');
    const conToken = leerConfiguracion({
      PASARELA_ADAPTADOR: 'mercadopago',
      MERCADOPAGO_ACCESS_TOKEN: 'x',
      PASARELA_SIMULADA_RESULTADO: 'rechazado',
    });
    expect(crearPasarela(conToken).nombre).toBe('mercadopago');
  });
});

describe('PasarelaMercadoPago (capa anticorrupción)', () => {
  it('traduce los estados del proveedor al vocabulario del dominio', () => {
    expect(traducirEstado('approved')).toBe('aprobado');
    expect(traducirEstado('rejected')).toBe('rechazado');
    expect(traducirEstado('in_process')).toBe('pendiente');
  });

  it('crea la preferencia, consulta y reembolsa con clave idempotente', async () => {
    const llamadas: { url: string; init?: RequestInit }[] = [];
    const respuestas: unknown[] = [
      { init_point: 'https://mp/pagar' },
      {
        results: [{ id: 7, status: 'approved', transaction_amount: 150, external_reference: 'p' }],
      },
      {
        results: [{ id: 7, status: 'approved', transaction_amount: 150, external_reference: 'p' }],
      },
      { id: 99 },
      {
        results: [{ id: 7, status: 'approved', transaction_amount: 150, external_reference: 'p' }],
      },
    ];
    const fetchFalso = (async (url: string, init?: RequestInit) => {
      llamadas.push({ url, init });
      return { ok: true, json: async () => respuestas.shift() } as Response;
    }) as typeof fetch;
    const mp = new PasarelaMercadoPago('token', 'https://mp', fetchFalso);
    expect(
      await mp.crearCobro({
        cobroId: 'c',
        pedidoId: 'p',
        montoCentimos: 15000,
        idempotencyKey: 'p',
      }),
    ).toEqual({ referencia: 'p', urlPago: 'https://mp/pagar' });
    expect(
      await mp.consultarEstado({ referencia: 'p', pedidoId: 'p', idempotencyKey: 'p' }),
    ).toMatchObject({
      estado: 'aprobado',
      montoCentimos: 15000,
    });
    expect(
      await mp.reembolsar({ idempotencyKey: 'reembolso:s', referencia: 'p', montoCentimos: 500 }),
    ).toEqual({ reembolsoId: '99' });
    expect((llamadas[3].init?.headers as Record<string, string>)['x-idempotency-key']).toBe(
      'reembolso:s',
    );
    expect(await mp.obtenerReporte(new Date(0), new Date())).toHaveLength(1);
  });

  it('propaga los errores HTTP del proveedor', async () => {
    const fetchFalso = (async () => ({ ok: false, status: 500 }) as Response) as typeof fetch;
    const mp = new PasarelaMercadoPago('token', 'https://mp', fetchFalso);
    await expect(
      mp.consultarEstado({ referencia: 'p', pedidoId: 'p', idempotencyKey: 'p' }),
    ).rejects.toThrow('500');
  });
});

describe('PasarelaSimulada', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('envía el webhook firmado cuando se configura una URL', async () => {
    const enviado = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', enviado);
    const p = new PasarelaSimulada({
      webhookUrl: 'http://localhost:3000/v1/webhooks/pasarela',
      secretoWebhook: 'clave',
      retrasoWebhookMs: 0,
    });
    await p.crearCobro({ cobroId: 'c', pedidoId: 'p', montoCentimos: 1, idempotencyKey: 'k' });
    await vi.waitFor(() => expect(enviado).toHaveBeenCalledOnce());
    const [, init] = enviado.mock.calls[0];
    expect(
      verificarXSignature({
        id: 'sim-k',
        cabeceraFirma: init.headers['x-signature'],
        requestId: init.headers['x-request-id'],
        secreto: 'clave',
        ahora: new Date(),
      }),
    ).toEqual({ valida: true, referencia: 'sim-k' });
  });
});

describe('manejadores de la cola pagos.eventos', () => {
  it('enrutan cada evento a Custodia y ejecutan las compensaciones registradas', async () => {
    const e = crearEntorno();
    await pedidoPagado(e);
    const manejadores = crearManejadoresPagos(e.casos.custodia, e.casos.ejecutor);
    expect(Object.keys(manejadores).sort()).toEqual([
      'DisputaAbierta',
      'DisputaResuelta',
      'EntregaConfirmada',
      'PedidoCancelado',
    ]);
    await manejadores.EntregaConfirmada(entrega(SUB_A, new Date()));
    await manejadores.DisputaResuelta(disputaResuelta(SUB_A, 'a_favor_comprador'));
    await vi.waitFor(() => expect(e.almacen.eventosDeTipo('ReembolsoEmitido')).toHaveLength(1));
  });
});
