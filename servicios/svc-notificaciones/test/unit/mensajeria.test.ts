import type { ConsumeMessage } from 'amqplib';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_INTENTOS,
  colaDeEspera,
  procesarMensaje,
} from '../../src/adaptadores/entrada/consumidor-eventos';
import {
  EventoInvalidoError,
  ValidadorEventos,
} from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { claveRuteo, crearEvento } from '../../src/dominio/eventos';

const validador = new ValidadorEventos();
const cola = 'svc-notificaciones.pruebas';
const VENDEDOR = '44444444-4444-4444-8444-444444444444';

function eventoSuspension() {
  return crearEvento(
    'VendedorSuspendido',
    'svc-vendedores',
    { vendedorId: VENDEDOR, motivo: 'fraude', suspendidoEn: new Date().toISOString() },
    'VEN-1',
  );
}

function mensaje(contenido: unknown, intentos?: number): ConsumeMessage {
  return {
    content: Buffer.from(JSON.stringify(contenido)),
    properties: { headers: intentos ? { 'x-intentos': intentos } : {} },
    fields: {},
  } as unknown as ConsumeMessage;
}

function canalFalso() {
  return {
    ack: vi.fn(),
    nack: vi.fn(),
    sendToQueue: vi.fn((_q, _b, _o, confirmar) => {
      confirmar(null);
      return true;
    }),
  };
}

describe('ValidadorEventos', () => {
  it('acepta un evento que cumple su contrato y arma la routing key', () => {
    const evento = eventoSuspension();
    expect(validador.validar(evento)).toBe(evento);
    expect(claveRuteo(evento)).toBe('VendedorSuspendido.v1');
  });

  it('rechaza un evento sin contrato o con campos faltantes', () => {
    expect(() => validador.validar({ tipo: 'Desconocido', version: 1 })).toThrow(
      EventoInvalidoError,
    );
    const evento = eventoSuspension();
    expect(() => validador.validar({ ...evento, datos: { vendedorId: VENDEDOR } })).toThrow(
      EventoInvalidoError,
    );
  });

  it('carga los contratos nuevos de la entrega 2', () => {
    const disputa = crearEvento(
      'DisputaAbierta',
      'svc-vendedores',
      {
        disputaId: VENDEDOR,
        subpedidoId: VENDEDOR,
        vendedorId: VENDEDOR,
        motivo: 'no llegó',
        abiertaEn: new Date().toISOString(),
      },
      'PED-1',
    );
    expect(() => validador.validar(disputa)).not.toThrow();
  });
});

describe('procesarMensaje (consumidor AMQP)', () => {
  it('confirma el mensaje cuando el manejador termina bien', async () => {
    const canal = canalFalso();
    const manejador = vi.fn().mockResolvedValue(undefined);
    await procesarMensaje(canal, mensaje(eventoSuspension()), {
      cola,
      validador,
      manejadores: { VendedorSuspendido: manejador },
    });
    expect(manejador).toHaveBeenCalledOnce();
    expect(canal.ack).toHaveBeenCalledOnce();
  });

  it('envía a la DLQ un evento que no cumple el contrato', async () => {
    const canal = canalFalso();
    await procesarMensaje(canal, mensaje({ tipo: 'VendedorSuspendido', version: 1 }), {
      cola,
      validador,
      manejadores: {},
    });
    expect(canal.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });

  it('ignora (confirma) eventos sin manejador', async () => {
    const canal = canalFalso();
    await procesarMensaje(canal, mensaje(eventoSuspension()), { cola, validador, manejadores: {} });
    expect(canal.ack).toHaveBeenCalledOnce();
  });

  it('reintenta con espera creciente y luego envía a la DLQ', async () => {
    const canal = canalFalso();
    const falla = vi.fn().mockRejectedValue(new Error('base caída'));
    const opciones = { cola, validador, manejadores: { VendedorSuspendido: falla } };
    await procesarMensaje(canal, mensaje(eventoSuspension()), opciones, 3);
    expect(canal.sendToQueue).toHaveBeenCalledWith(
      'notificaciones.reintento-30s',
      expect.any(Buffer),
      expect.objectContaining({ headers: expect.objectContaining({ 'x-intentos': 1 }) }),
      expect.any(Function),
    );
    expect(canal.ack).toHaveBeenCalledOnce();

    const canal2 = canalFalso();
    await procesarMensaje(canal2, mensaje(eventoSuspension(), 2), opciones, 3);
    expect(canal2.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });
});

describe('ESC-PED-02: reintentos con espera creciente (ADR-TAC-PED-02)', () => {
  it('espera 30 s, 1, 2 y 4 min y luego cada 5 min hasta 48 intentos (unas 3.7 h)', () => {
    expect(MAX_INTENTOS).toBe(48);
    const esperas = Array.from({ length: MAX_INTENTOS - 1 }, (_, i) => colaDeEspera(i + 1));
    expect(esperas.slice(0, 5).map((e) => e.cola)).toEqual([
      'notificaciones.reintento-30s',
      'notificaciones.reintento-1m',
      'notificaciones.reintento-2m',
      'notificaciones.reintento-4m',
      'notificaciones.reintento-5m',
    ]);
    expect(esperas.slice(4).every((e) => e.cola === 'notificaciones.reintento-5m')).toBe(true);
    const totalMin = esperas.reduce((t, e) => t + e.ttl, 0) / 60000;
    expect(totalMin).toBeGreaterThan(210); // 7.5 min + 43 x 5 min = 222.5 min
    expect(totalMin).toBeLessThan(240);
  });

  it('el intento 47 vuelve a la cola de 5 min y el 48 va a la DLQ (no se pierde)', async () => {
    const falla = vi.fn().mockRejectedValue(new Error('Ambassador respondió 503'));
    const opciones = { cola, validador, manejadores: { VendedorSuspendido: falla } };
    const canal = canalFalso();
    await procesarMensaje(canal, mensaje(eventoSuspension(), 46), opciones);
    expect(canal.sendToQueue).toHaveBeenCalledWith(
      'notificaciones.reintento-5m',
      expect.any(Buffer),
      expect.objectContaining({ persistent: true }),
      expect.any(Function),
    );
    expect(canal.ack).toHaveBeenCalledOnce();

    const ultimo = canalFalso();
    await procesarMensaje(ultimo, mensaje(eventoSuspension(), 47), opciones);
    expect(ultimo.sendToQueue).not.toHaveBeenCalled();
    expect(ultimo.nack).toHaveBeenCalledWith(expect.anything(), false, false); // DLQ durable
  });
});
