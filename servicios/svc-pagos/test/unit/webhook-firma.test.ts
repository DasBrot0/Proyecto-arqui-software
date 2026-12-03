import { describe, expect, it } from 'vitest';
import {
  firmarXSignature,
  leerXSignature,
  verificarXSignature,
} from '../../src/adaptadores/salida/pasarela/x-signature';

// ESC-PAG-06 / ADR-TAC-PAG-06: firma x-signature (ts + v1) con ventana de 5 min contra reenvíos
describe('firma x-signature del webhook', () => {
  const ahora = new Date('2026-12-03T15:00:00Z');
  const ts = ahora.getTime() / 1000;
  const verificar = (
    cabeceraFirma: string | undefined,
    extra: Partial<{ id: string; ahora: Date; secreto: string }> = {},
  ) =>
    verificarXSignature({
      id: 'sim-1',
      cabeceraFirma,
      requestId: 'req-1',
      secreto: 'clave',
      ahora,
      ...extra,
    });

  it('acepta una firma válida y reciente', () => {
    expect(verificar(firmarXSignature('sim-1', 'req-1', ts, 'clave'))).toEqual({
      valida: true,
      referencia: 'sim-1',
    });
    expect(verificar(firmarXSignature('sim-1', 'req-1', ts - 299, 'clave')).valida).toBe(true);
  });

  it('rechaza un reenvío con marca de tiempo de más de 5 min', () => {
    expect(verificar(firmarXSignature('sim-1', 'req-1', ts - 301, 'clave'))).toEqual({
      valida: false,
      motivo: 'fuera_de_ventana',
    });
  });

  it('rechaza firmas alteradas, de otro cobro, ausentes, mal formadas o sin secreto', () => {
    const firma = firmarXSignature('sim-1', 'req-1', ts, 'clave');
    expect(verificar(firma, { id: 'sim-2' }).valida).toBe(false);
    expect(verificar(firmarXSignature('sim-1', 'req-1', ts, 'otra'))).toEqual({
      valida: false,
      motivo: 'firma_invalida',
    });
    expect(verificar(undefined).valida).toBe(false);
    expect(verificar('v1=abc').valida).toBe(false);
    expect(verificar(`ts=${ts},v1=zz`).valida).toBe(false);
    expect(verificar(firma, { secreto: '' }).valida).toBe(false);
  });

  it('lee ts y v1 de la cabecera', () => {
    expect(leerXSignature('ts=10, v1=ab')).toEqual({ ts: '10', v1: 'ab' });
    expect(leerXSignature('ts=x,v1=ab')).toBeNull();
  });
});
