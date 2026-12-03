import { Router } from 'express';
import type { ServicioDisputas } from '../dominio/disputas';
import type { ServicioResenas } from '../dominio/resenas';
import type { ServicioVendedores } from '../dominio/vendedores';
import { analistaDe, usuarioDe } from './usuario';

export interface Servicios {
  vendedores: ServicioVendedores;
  resenas: ServicioResenas;
  disputas: ServicioDisputas;
}

export function rutasVendedores({ vendedores, resenas }: Servicios): Router {
  const router = Router();

  // RF-VEN-01: el registro se acepta y la verificación sigue en segundo plano (202)
  router.post('/vendedores', async (req, res) => {
    const usuario = usuarioDe(req);
    res.status(202).json(await vendedores.registrar(usuario.id, req.body ?? {}));
  });

  router.get('/vendedores/yo', async (req, res) => {
    res.json(await vendedores.estadoPropio(usuarioDe(req).id));
  });

  router.get('/vendedores/observados', async (req, res) => {
    analistaDe(req);
    res.json({ items: await vendedores.listarObservados() });
  });

  router.get('/vendedores/:id', async (req, res) => {
    res.json(await vendedores.perfil(req.params.id));
  });

  router.get('/vendedores/:id/habilitado', async (req, res) => {
    res.json({ puedePublicar: await vendedores.puedePublicar(req.params.id) });
  });

  router.get('/vendedores/:id/resenas', async (req, res) => {
    res.json({ items: await resenas.listar(req.params.id) });
  });

  router.post('/vendedores/:id/revision', async (req, res) => {
    analistaDe(req);
    res.json(await vendedores.revisar(req.params.id, req.body?.aprobar, req.body?.motivo));
  });

  router.post('/vendedores/:id/suspension', async (req, res) => {
    analistaDe(req);
    res.json(await vendedores.suspender(req.params.id, req.body?.motivo));
  });

  router.post('/resenas', async (req, res) => {
    res.status(201).json(await resenas.registrar(usuarioDe(req).id, req.body ?? {}));
  });

  return router;
}

export function rutasDisputas({ disputas }: Servicios): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    res.status(201).json(await disputas.abrir(usuarioDe(req).id, req.body ?? {}));
  });

  router.get('/', async (req, res) => {
    analistaDe(req);
    res.json({ items: await disputas.listarAbiertas() });
  });

  router.get('/:id', async (req, res) => {
    res.json(await disputas.obtener(usuarioDe(req), req.params.id));
  });

  router.post('/:id/mensajes', async (req, res) => {
    res
      .status(201)
      .json(await disputas.agregarMensaje(usuarioDe(req), req.params.id, req.body ?? {}));
  });

  router.post('/:id/resolucion', async (req, res) => {
    res.json(await disputas.resolver(analistaDe(req), req.params.id, req.body ?? {}));
  });

  return router;
}
