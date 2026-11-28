import express, { type ErrorRequestHandler } from 'express';
import { rutasConexiones } from './api/rutas';
import type { AvisosTiempoReal } from './dominio/avisos';
import { NoAutorizadoError, SolicitudInvalidaError } from './dominio/puertos';
import { log } from './observabilidad/log';
import { conexiones, medirSolicitudes, registro } from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export function crearApp(avisos: AvisosTiempoReal, verificarListo?: () => Promise<void>) {
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use(medirSolicitudes);
  app.use(rutasSalud(verificarListo));

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  app.use('/v1/conexiones', rutasConexiones(avisos));

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof NoAutorizadoError) {
      // API Gateway rechaza la conexión WebSocket si $connect no responde 2xx
      conexiones.inc({ operacion: 'rechazada' });
      res.status(401).json({ error: 'No autorizado' });
      return;
    }
    if (err instanceof SolicitudInvalidaError || err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: err.message });
      return;
    }
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);
  return app;
}
