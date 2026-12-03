import { Router } from 'express';

// Health check del ALB: solo responde si el proceso está vivo.
export function rutasSalud(): Router {
  const router = Router();
  router.get('/salud', (_req, res) => {
    res.json({ estado: 'ok' });
  });
  return router;
}
