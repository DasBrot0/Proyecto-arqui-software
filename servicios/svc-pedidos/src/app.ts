import express, { type ErrorRequestHandler } from 'express';
import { rutasInternas, rutasPedidos, type DependenciasApi } from './api/rutas';
import {
  ConflictoError,
  NoEncontradoError,
  PrecioNoCoincideError,
  ServicioNoDisponibleError,
  SolicitudInvalidaError,
} from './dominio/errores';
import { log } from './observabilidad/log';
import { medirSolicitudes, registro } from './observabilidad/metricas';
import { rutaSalud } from './salud/salud';

export function crearApp(d: DependenciasApi) {
  const app = express();
  app.use(express.json());
  app.use(medirSolicitudes);

  app.use(rutaSalud());
  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  app.use('/v1/interno', rutasInternas(d.pedidos));
  app.use('/v1', rutasPedidos(d));

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof SolicitudInvalidaError || err instanceof RangeError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof NoEncontradoError) {
      res.status(404).json({ error: err.message });
      return;
    }
    // ESC-PED-05 · ADR-TAC-PED-05: precio manipulado → 409 con los precios vigentes
    if (err instanceof PrecioNoCoincideError) {
      res.status(409).json({ error: err.message, preciosVigentes: err.preciosVigentes });
      return;
    }
    if (err instanceof ConflictoError) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err instanceof ServicioNoDisponibleError) {
      res.status(503).json({ error: err.message });
      return;
    }
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);

  return app;
}
