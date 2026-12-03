import { Router, type Request } from 'express';
import type { AvisosTiempoReal } from '../dominio/avisos';
import { conexiones } from '../observabilidad/metricas';

// Integraciones de las rutas de la API Gateway WebSocket API (por VPC Link y NLB interno; no se
// publican en la HTTP API):
//   $connect    → POST   /v1/conexiones                      (valida el JWT; 401 rechaza)
//   $disconnect → DELETE /v1/conexiones/{connectionId}
//   ping        → POST   /v1/conexiones/{connectionId}/ping  (selección $request.body.accion)
// En $connect la integración mapea context.connectionId al encabezado X-Connection-Id (o al
// cuerpo) y el querystring token (o usuarioId en local).
function credenciales(req: Request) {
  const autorizacion = req.header('Authorization');
  const token =
    (typeof req.query.token === 'string' ? req.query.token : undefined) ??
    (autorizacion?.startsWith('Bearer ') ? autorizacion.slice(7) : undefined) ??
    (typeof req.body?.token === 'string' ? req.body.token : undefined);
  const usuarioId =
    (typeof req.query.usuarioId === 'string' ? req.query.usuarioId : undefined) ??
    (typeof req.body?.usuarioId === 'string' ? req.body.usuarioId : undefined);
  return { token, usuarioId };
}

export function rutasConexiones(avisos: AvisosTiempoReal): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const connectionId = req.header('X-Connection-Id') ?? req.body?.connectionId;
    const usuarioId = await avisos.conectar(connectionId, credenciales(req));
    conexiones.inc({ operacion: 'connect' });
    res.json({ connectionId, usuarioId });
  });

  router.delete('/:connectionId', async (req, res) => {
    await avisos.desconectar(req.params.connectionId);
    conexiones.inc({ operacion: 'disconnect' });
    res.status(204).end();
  });

  router.post('/:connectionId/ping', async (req, res) => {
    const vigente = await avisos.ping(req.params.connectionId);
    conexiones.inc({ operacion: 'ping' });
    if (!vigente) {
      res.status(404).json({ error: 'Conexión no registrada' });
      return;
    }
    res.json({ tipo: 'pong' });
  });

  return router;
}
