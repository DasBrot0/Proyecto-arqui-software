import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ResultadoWebhook } from '../../../dominio/puertos';

// ESC-PAG-06 (seguridad, webhook falso o reenviado; DEC-41).
// Esquema de firma de webhooks de Mercado Pago (ADR-TAC-PAG-06), que también imita la pasarela
// simulada. Cabecera `x-signature: ts=<epoch en s>,v1=<hex>` y cabecera `x-request-id`. La firma es
// el HMAC-SHA256 del manifiesto `id:<id>;request-id:<x-request-id>;ts:<ts>;` con el secreto del
// webhook. Se rechaza si la marca de tiempo se aleja más de 5 min del reloj (anti-reenvío).
export const TOLERANCIA_WEBHOOK_S = 300;

export function manifiesto(id: string, requestId: string, ts: string): string {
  return `id:${id};request-id:${requestId};ts:${ts};`;
}

export function firmarXSignature(
  id: string,
  requestId: string,
  tsSegundos: number,
  secreto: string,
): string {
  const ts = String(tsSegundos);
  const v1 = createHmac('sha256', secreto)
    .update(manifiesto(id, requestId, ts))
    .digest('hex');
  return `ts=${ts},v1=${v1}`;
}

// Lee `ts` y `v1` de la cabecera; null si falta alguno.
export function leerXSignature(cabecera: string | undefined): { ts: string; v1: string } | null {
  if (!cabecera) return null;
  const partes = new Map(
    cabecera.split(',').map((p) => {
      const [k, ...v] = p.trim().split('=');
      return [k, v.join('=')] as const;
    }),
  );
  const ts = partes.get('ts');
  const v1 = partes.get('v1');
  if (!ts || !v1 || !/^\d+$/.test(ts) || !/^[0-9a-f]+$/i.test(v1)) return null;
  return { ts, v1 };
}

// Verifica la firma de una notificación cuyo identificador ya se extrajo. Comparación en tiempo
// constante. No decide qué cobro es: solo si la notificación es auténtica y reciente.
export function verificarXSignature(p: {
  id: string;
  cabeceraFirma: string | undefined;
  requestId: string | undefined;
  secreto: string;
  ahora: Date;
  toleranciaS?: number;
}): ResultadoWebhook {
  const firma = leerXSignature(p.cabeceraFirma);
  if (!firma || !p.secreto) return { valida: false, motivo: 'firma_invalida' };
  const desfaseS = Math.abs(p.ahora.getTime() / 1000 - Number(firma.ts));
  if (desfaseS > (p.toleranciaS ?? TOLERANCIA_WEBHOOK_S)) {
    return { valida: false, motivo: 'fuera_de_ventana' };
  }
  const esperada = createHmac('sha256', p.secreto)
    .update(manifiesto(p.id, p.requestId ?? '', firma.ts))
    .digest();
  const recibida = Buffer.from(firma.v1, 'hex');
  if (recibida.length !== esperada.length || !timingSafeEqual(recibida, esperada)) {
    return { valida: false, motivo: 'firma_invalida' };
  }
  return { valida: true, referencia: p.id };
}
