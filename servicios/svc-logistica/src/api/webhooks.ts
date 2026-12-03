import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { Counter } from 'prom-client';
import { SolicitudInvalidaError } from '../dominio/errores';
import type { ColaEstadosCourier } from '../dominio/puertos';
import { log } from '../observabilidad/log';
import { registro } from '../observabilidad/metricas';

export class FirmaInvalidaError extends Error {}
// La cola de estados está llena (x-overflow reject-publish): el courier debe reintentar (503)
export class ColaLlenaError extends Error {}

// Cabeceras del webhook (ADR-TAC-LOG-05)
export const CABECERA_FIRMA = 'X-Qhatu-Firma';
export const CABECERA_TIMESTAMP = 'X-Qhatu-Timestamp'; // segundos Unix

export type MotivoRechazo =
  'courier_sin_secreto' | 'sin_firma' | 'sin_timestamp' | 'timestamp_vencido' | 'firma_invalida';

const rechazos = new Counter({
  name: 'webhook_rechazos_total',
  help: 'Webhooks de couriers rechazados con 401, por courier y motivo (ESC-LOG-05)',
  labelNames: ['courier', 'motivo'] as const,
  registers: [registro],
});

// HMAC-SHA256(secreto, timestamp + "." + cuerpo crudo), en hexadecimal
export function firmar(secreto: string, timestamp: string, cuerpo: Buffer | string): string {
  return createHmac('sha256', secreto).update(`${timestamp}.`).update(cuerpo).digest('hex');
}

export interface VerificacionFirma {
  secreto: string | undefined;
  cuerpo: Buffer;
  firma: string | undefined;
  timestamp: string | undefined;
  ahoraSegundos: number;
  ventanaSegundos: number;
}

// Devuelve null si la notificación es auténtica o el motivo del rechazo. Compara en tiempo
// constante y rechaza marcas de tiempo fuera de la ventana (un mensaje capturado no se puede
// reenviar después de 5 min).
export function verificarFirma(v: VerificacionFirma): MotivoRechazo | null {
  if (!v.secreto) return 'courier_sin_secreto';
  if (!v.firma) return 'sin_firma';
  if (!v.timestamp || !/^\d{1,12}$/.test(v.timestamp)) return 'sin_timestamp';
  if (Math.abs(v.ahoraSegundos - Number(v.timestamp)) > v.ventanaSegundos) {
    return 'timestamp_vencido';
  }
  const esperada = Buffer.from(firmar(v.secreto, v.timestamp, v.cuerpo), 'hex');
  const recibida = Buffer.from(v.firma.replace(/^sha256=/, ''), 'hex');
  const valida = esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
  return valida ? null : 'firma_invalida';
}

// Identificador de la notificación: la firma es única por (marca de tiempo, cuerpo), así que un
// reenvío del mismo mensaje produce el mismo id y se descarta en evento_procesado.
export function idNotificacion(courierId: string, firma: string): string {
  const h = createHash('sha256').update(`${courierId}:${firma}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// "courier-rapido=secreto1,courier-andino=secreto2" (en producción, desde Secrets Manager)
export function leerSecretos(valor: string | undefined): Record<string, string> {
  const secretos: Record<string, string> = {};
  for (const par of (valor ?? '').split(',')) {
    const [courier, ...resto] = par.split('=');
    if (courier && resto.length) secretos[courier.trim()] = resto.join('=').trim();
  }
  return secretos;
}

export interface OpcionesReceptor {
  secretos: Record<string, string>;
  cola: ColaEstadosCourier;
  ventanaSegundos?: number;
  reloj?: () => number; // ms
}

// ESC-LOG-05 (seguridad) y ESC-LOG-08 (interoperabilidad), DEC-26 de la iteración 3 (9.4.3).
// Receptor de webhooks (ADR-LOG-02 + ADR-TAC-LOG-05): verifica firma y marca de tiempo con el
// cuerpo crudo, deja la notificación en la cola durable `logistica.estados-courier` y responde
// 202 sin procesarla; el Consumidor de estados la aplica. Los rechazos se registran con su motivo.
export function rutasWebhooks({
  secretos,
  cola,
  ventanaSegundos = 300,
  reloj = Date.now,
}: OpcionesReceptor): Router {
  const router = Router();
  router.post(
    '/couriers/:courierId',
    express.raw({ type: '*/*', limit: '64kb' }),
    async (req, res) => {
      const courierId = req.params.courierId;
      const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const firma = req.header(CABECERA_FIRMA);
      const motivo = verificarFirma({
        secreto: secretos[courierId],
        cuerpo,
        firma,
        timestamp: req.header(CABECERA_TIMESTAMP),
        ahoraSegundos: Math.floor(reloj() / 1000),
        ventanaSegundos,
      });
      if (motivo) {
        rechazos.inc({ courier: courierId, motivo });
        log('warn', 'Webhook de courier rechazado', { courier: courierId, ip: req.ip, motivo });
        throw new FirmaInvalidaError('Firma inválida');
      }
      let datos: Record<string, unknown>;
      try {
        datos = JSON.parse(cuerpo.toString('utf8'));
      } catch {
        throw new SolicitudInvalidaError('JSON inválido');
      }
      if (!datos || typeof datos !== 'object' || Array.isArray(datos)) {
        throw new SolicitudInvalidaError('El cuerpo debe ser un objeto JSON');
      }
      const id = idNotificacion(courierId, firma!);
      await cola.encolar({
        courierId,
        idNotificacion: id,
        cuerpo: datos,
        recibidoEn: new Date(reloj()).toISOString(),
      });
      res.status(202).json({ encolado: true, idNotificacion: id });
    },
  );
  return router;
}
