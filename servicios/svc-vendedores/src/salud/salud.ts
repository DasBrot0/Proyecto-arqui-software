import { Router } from 'express';
import { registro } from '../observabilidad/metricas';

// GET /salud para el health check del ALB y GET /metricas para Prometheus/CloudWatch
export function rutasSalud(): Router {
  const router = Router();
  router.get('/salud', (_req, res) => {
    res.json({ estado: 'ok' });
  });
  router.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });
  return router;
}
