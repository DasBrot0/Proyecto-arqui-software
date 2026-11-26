import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import type { ServicioEnvios } from '../dominio/envios';
import { SolicitudInvalidaError } from '../dominio/errores';
import { log } from '../observabilidad/log';

export class FirmaInvalidaError extends Error {}

export function firmar(secreto: string, cuerpo: Buffer | string): string {
  return createHmac('sha256', secreto).update(cuerpo).digest('hex');
}

// Compara en tiempo constante la firma HMAC-SHA256 del cuerpo crudo (ADR-TAC-LOG-05)
export function firmaValida(
  secreto: string | undefined,
  cuerpo: Buffer,
  firma: string | undefined,
) {
  if (!secreto || !firma) return false;
  const esperada = Buffer.from(firmar(secreto, cuerpo), 'hex');
  const recibida = Buffer.from(firma.replace(/^sha256=/, ''), 'hex');
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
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

// Receptor de webhooks de couriers con API: valida la firma con el cuerpo crudo, aplica el estado
// en el modelo común y responde 202. Las notificaciones sin firma válida se rechazan y registran.
export function rutasWebhooks(envios: ServicioEnvios, secretos: Record<string, string>): Router {
  const router = Router();
  router.post(
    '/couriers/:courierId',
    express.raw({ type: '*/*', limit: '64kb' }),
    async (req, res) => {
      const courierId = req.params.courierId;
      const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!firmaValida(secretos[courierId], cuerpo, req.header('x-firma'))) {
        log('warn', 'Webhook de courier con firma inválida', { courier: courierId, ip: req.ip });
        throw new FirmaInvalidaError('Firma inválida');
      }
      let datos: Record<string, unknown>;
      try {
        datos = JSON.parse(cuerpo.toString('utf8'));
      } catch {
        throw new SolicitudInvalidaError('JSON inválido');
      }
      const resultado = await envios.registrarEstadoWebhook(courierId, datos);
      res.status(202).json({ resultado });
    },
  );
  return router;
}
