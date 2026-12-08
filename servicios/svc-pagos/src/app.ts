import express, { type ErrorRequestHandler } from 'express';
import { rutasCobros } from './api/cobros';
import { rutasEstadoPago } from './api/estado-pago';
import { rutasOperaciones } from './api/operaciones';
import { rutasWebhooks } from './api/webhooks';
import type { ConfirmarPago, IniciarCobro } from './dominio/casos-uso/cobros';
import {
  AccesoDenegadoError,
  ConflictoError,
  FirmaInvalidaError,
  NoEncontradoError,
  SolicitudInvalidaError,
} from './dominio/errores';
import type { UnidadDeTrabajo } from './dominio/puertos';
import { log } from './observabilidad/log';
import { medirSolicitudes, registro } from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export interface DependenciasApp {
  uow: UnidadDeTrabajo;
  iniciarCobro: IniciarCobro;
  confirmarPago: ConfirmarPago;
}

export function crearApp(deps: DependenciasApp) {
  const app = express();
  app.use(medirSolicitudes);
  app.use(rutasSalud());
  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });
  // El webhook necesita el cuerpo crudo para verificar la firma: va antes de express.json()
  app.use('/v1/webhooks', rutasWebhooks(deps.confirmarPago));
  app.use(express.json());
  app.use('/v1', rutasCobros(deps.iniciarCobro, deps.uow));
  app.use('/v1', rutasEstadoPago(deps.uow));
  app.use('/v1', rutasOperaciones(deps.uow));

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof SolicitudInvalidaError || err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof FirmaInvalidaError) {
      res.status(401).json({ error: 'Firma inválida', motivo: err.message });
      return;
    }
    if (err instanceof AccesoDenegadoError) {
      res.status(403).json({ error: err.message });
      return;
    }
    if (err instanceof NoEncontradoError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof ConflictoError) {
      res.status(409).json({ error: err.message });
      return;
    }
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);

  return app;
}
