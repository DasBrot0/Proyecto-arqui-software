import express, { Router } from 'express';
import type { ConfirmarPago } from '../dominio/casos-uso/cobros';
import { FirmaInvalidaError } from '../dominio/errores';
import { log } from '../observabilidad/log';
import { webhooksRechazados } from '../observabilidad/metricas';

// Receptor de webhooks de la pasarela (ESC-PAG-06). La autenticidad (firma `x-signature` con marca
// de tiempo de 5 min como máximo) la verifica el adaptador de la pasarela por el puerto; si es
// válida, el estado se confirma consultando a la pasarela.
export function rutasWebhooks(confirmar: ConfirmarPago): Router {
  const router = Router();

  router.post('/pasarela', express.raw({ type: '*/*', limit: '64kb' }), async (req, res) => {
    const cuerpo: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      const estado = await confirmar.desdeWebhook({
        cabeceras: {
          'x-signature': req.get('x-signature'),
          'x-request-id': req.get('x-request-id'),
        },
        cuerpo,
        ahora: new Date(),
        origen: req.ip,
      });
      res.status(200).json({ estado });
    } catch (err) {
      if (err instanceof FirmaInvalidaError) {
        webhooksRechazados.inc({ motivo: err.message });
        log('warn', 'Webhook de la pasarela con firma inválida', {
          ip: req.ip,
          motivo: err.message,
        });
      }
      throw err;
    }
  });

  return router;
}
