import express, { type ErrorRequestHandler } from 'express';
import { rutasLogistica } from './api/rutas';
import { manejadorErrores } from './api/usuario';
import { ColaLlenaError, FirmaInvalidaError, rutasWebhooks } from './api/webhooks';
import type { ServicioCotizacion } from './dominio/cotizacion';
import type { ServicioEnvios } from './dominio/envios';
import type { ColaEstadosCourier } from './dominio/puertos';
import { SERVICIO } from './observabilidad/log';
import { medirSolicitudes } from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export interface Dependencias {
  cotizacion: ServicioCotizacion;
  envios: ServicioEnvios;
  secretosWebhook: Record<string, string>;
  colaEstados: ColaEstadosCourier;
  ventanaFirmaSegundos?: number;
}

const firmaInvalida: ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof FirmaInvalidaError) {
    res.status(401).json({ error: err.message });
    return;
  }
  if (err instanceof ColaLlenaError) {
    res.status(503).set('Retry-After', '30').json({ error: err.message });
    return;
  }
  next(err);
};

export function crearApp({
  cotizacion,
  envios,
  secretosWebhook,
  colaEstados,
  ventanaFirmaSegundos,
}: Dependencias) {
  const app = express();
  app.use(medirSolicitudes);
  app.use(rutasSalud());
  // Los webhooks necesitan el cuerpo crudo para verificar la firma: van antes de express.json
  app.use(
    '/v1/webhooks',
    rutasWebhooks({
      secretos: secretosWebhook,
      cola: colaEstados,
      ventanaSegundos: ventanaFirmaSegundos,
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use('/v1', rutasLogistica(cotizacion, envios));
  app.use(firmaInvalida);
  app.use(manejadorErrores(SERVICIO));
  return app;
}
