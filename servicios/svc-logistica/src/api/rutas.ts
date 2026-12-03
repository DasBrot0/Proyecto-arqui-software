import { Router } from 'express';
import type { ServicioCotizacion } from '../dominio/cotizacion';
import type { ServicioEnvios } from '../dominio/envios';
import { coordinadorDe, usuarioDe } from './usuario';

export function rutasLogistica(cotizacion: ServicioCotizacion, envios: ServicioEnvios): Router {
  const router = Router();

  // contratos/apis/cotizaciones.v1.yaml (la consume svc-pedidos en el checkout)
  router.post('/cotizaciones', async (req, res) => {
    res.json(await cotizacion.cotizar(req.body ?? {}));
  });

  router.get('/envios/:subpedidoId', async (req, res) => {
    res.json(await envios.seguimiento(usuarioDe(req), req.params.subpedidoId));
  });

  router.get('/couriers', async (req, res) => {
    coordinadorDe(req);
    res.json({ items: await envios.listarCouriers() });
  });

  // Strangler Fig: el coordinador migra un courier de ARCHIVO a API (o lo regresa)
  // (ESC-STRANGLER-01, DEC-29, 8.4): cambio vigente en la siguiente asignación, sin desplegar
  router.patch('/couriers/:id', async (req, res) => {
    coordinadorDe(req);
    res.json(await envios.cambiarModoIntegracion(req.params.id, req.body?.modoIntegracion));
  });

  return router;
}
