import express from 'express';
import { registro } from './observabilidad/metricas';

// HTTP mínimo del worker: salud para el orquestador y métricas para Prometheus/CloudWatch.
export function crearApp() {
  const app = express();
  app.get('/salud', (_req, res) => {
    res.json({ estado: 'ok' });
  });
  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });
  return app;
}
