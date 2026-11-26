import express, { Router } from 'express';
import type { ConfirmarPago } from '../dominio/casos-uso/cobros';
import { FirmaInvalidaError, SolicitudInvalidaError } from '../dominio/errores';
import { firmaValida } from '../dominio/firma-webhook';
import { log } from '../observabilidad/log';
import { webhooksRechazados } from '../observabilidad/metricas';

// Receptor de webhooks de la pasarela (ESC-PAG-06): verifica la firma HMAC-SHA256 del cuerpo crudo
// (cabecera X-Firma) en tiempo constante; si es válida, confirma el estado consultando a la pasarela.
export function rutasWebhooks(confirmar: ConfirmarPago, secreto: string): Router {
  const router = Router();

  router.post('/pasarela', express.raw({ type: '*/*', limit: '64kb' }), async (req, res) => {
    const cuerpo: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!firmaValida(cuerpo, req.get('X-Firma'), secreto)) {
      webhooksRechazados.inc();
      log('warn', 'Webhook de la pasarela con firma inválida', { ip: req.ip });
      throw new FirmaInvalidaError('Firma inválida');
    }
    let datos: { referencia?: unknown };
    try {
      datos = JSON.parse(cuerpo.toString('utf8'));
    } catch {
      throw new SolicitudInvalidaError('Cuerpo del webhook inválido');
    }
    if (typeof datos.referencia !== 'string' || datos.referencia === '') {
      throw new SolicitudInvalidaError('Falta la referencia del cobro');
    }
    const estado = await confirmar.desdePasarela(datos.referencia);
    res.status(200).json({ estado });
  });

  return router;
}
