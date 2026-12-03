import express, { type ErrorRequestHandler } from 'express';
import { rutasLogistica } from './api/rutas';
import { manejadorErrores } from './api/usuario';
import { FirmaInvalidaError, rutasWebhooks } from './api/webhooks';
import type { ServicioCotizacion } from './dominio/cotizacion';
import type { ServicioEnvios } from './dominio/envios';
import { SERVICIO } from './observabilidad/log';
import { medirSolicitudes } from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export interface Dependencias {
  cotizacion: ServicioCotizacion;
  envios: ServicioEnvios;
  secretosWebhook: Record<string, string>;
}

const firmaInvalida: ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof FirmaInvalidaError) {
    res.status(401).json({ error: err.message });
    return;
  }
  next(err);
};

export function crearApp({ cotizacion, envios, secretosWebhook }: Dependencias) {
  const app = express();
  app.use(medirSolicitudes);
  app.use(rutasSalud());
  // Los webhooks necesitan el cuerpo crudo para verificar la firma: van antes de express.json
  app.use('/v1/webhooks', rutasWebhooks(envios, secretosWebhook));
  app.use(express.json({ limit: '100kb' }));
  app.use('/v1', rutasLogistica(cotizacion, envios));
  app.use(firmaInvalida);
  app.use(manejadorErrores(SERVICIO));
  return app;
}
