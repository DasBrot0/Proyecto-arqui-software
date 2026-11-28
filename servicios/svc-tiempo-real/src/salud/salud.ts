import { Router } from 'express';

// GET /salud: health check del ALB (proceso vivo). GET /salud/lista: dependencias disponibles.
export function rutasSalud(verificarListo?: () => Promise<void>): Router {
  const router = Router();
  router.get('/salud', (_req, res) => {
    res.json({ estado: 'ok' });
  });
  router.get('/salud/lista', async (_req, res) => {
    try {
      await verificarListo?.();
      res.json({ estado: 'ok' });
    } catch (err) {
      res.status(503).json({ estado: 'no_disponible', error: String(err) });
    }
  });
  return router;
}
