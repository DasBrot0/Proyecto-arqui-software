import express, { type ErrorRequestHandler } from 'express';
import { RepositorioProductosMemoria } from './adaptadores/salida/repositorio-productos-memoria';
import { rutasPreciosStock } from './api/precios-stock';
import { SolicitudInvalidaError } from './dominio/precio-stock';
import { medirSolicitudes, registro } from './observabilidad/metricas';

export function crearApp(repositorio = new RepositorioProductosMemoria()) {
  const app = express();
  app.use(express.json());
  app.use(medirSolicitudes);

  // Health check del ALB: solo responde si el proceso está vivo
  app.get('/salud', (_req, res) => {
    res.json({ estado: 'ok' });
  });

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  app.use('/v1/precios-stock', rutasPreciosStock(repositorio));

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof SolicitudInvalidaError) {
      res.status(400).json({ error: err.message });
      return;
    }
    // Log estructurado en una línea JSON para que CloudWatch Logs / Loki puedan filtrarlo
    console.error(
      JSON.stringify({
        nivel: 'error',
        servicio: 'svc-catalogo',
        ruta: req.originalUrl,
        mensaje: err instanceof Error ? err.message : String(err),
        fecha: new Date().toISOString(),
      }),
    );
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);

  return app;
}
