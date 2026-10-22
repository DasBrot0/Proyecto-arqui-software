import { Router } from 'express';
import type { RepositorioProductosMemoria } from '../adaptadores/salida/repositorio-productos-memoria';
import { aItemPrecioStock, validarProductoIds } from '../dominio/precio-stock';

export function rutasPreciosStock(repositorio: RepositorioProductosMemoria): Router {
  const router = Router();

  router.post('/consultas', async (req, res) => {
    const ids = validarProductoIds(req.body?.productoIds);
    const productos = await repositorio.buscarPorIds(ids);
    res.json({ items: productos.map(aItemPrecioStock) });
  });

  return router;
}
