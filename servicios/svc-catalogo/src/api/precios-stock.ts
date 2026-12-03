import { Router } from 'express';
import type { ConsultasCatalogo } from '../dominio/casos-uso/consultas';

// API de precio y stock para Pedidos (contratos/apis/precios-stock.v1.yaml). Sin caché.
// PORCENTAJE_FALLAS (0 a 100) simula caídas de la base para probar las alertas (demo 0.2.3).
export function rutasPreciosStock(consultas: ConsultasCatalogo, porcentajeFallas = 0): Router {
  const router = Router();

  router.post('/consultas', async (req, res) => {
    if (Math.random() * 100 < porcentajeFallas) {
      throw new Error('Base de datos no disponible (falla simulada)');
    }
    res.json({ items: await consultas.preciosStock(req.body?.productoIds) });
  });

  return router;
}
