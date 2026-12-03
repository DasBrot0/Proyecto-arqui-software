import type { ErrorRequestHandler, Request } from 'express';
import {
  ConflictoError,
  esUuid,
  NoAutorizadoError,
  NoEncontradoError,
  ReglaNegocioError,
  SolicitudInvalidaError,
} from '../dominio/errores';
import { log } from '../observabilidad/log';

export class NoAutenticadoError extends Error {}

export interface UsuarioSolicitud {
  id: string;
  rol: 'coordinador' | 'usuario';
}

// El API Gateway valida el JWT de Cognito y reenvía el usuario en X-Usuario-Id y su grupo en X-Rol.
export function usuarioDe(req: Request): UsuarioSolicitud {
  const id = req.header('x-usuario-id');
  if (!esUuid(id)) throw new NoAutenticadoError('Falta X-Usuario-Id');
  return { id, rol: req.header('x-rol') === 'coordinador' ? 'coordinador' : 'usuario' };
}

export function coordinadorDe(req: Request): UsuarioSolicitud {
  const usuario = usuarioDe(req);
  if (usuario.rol !== 'coordinador') {
    throw new NoAutorizadoError('Operación reservada al coordinador logístico');
  }
  return usuario;
}

export function manejadorErrores(servicio: string): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const codigos: [new (...a: never[]) => Error, number][] = [
      [SolicitudInvalidaError, 400],
      [NoAutenticadoError, 401],
      [NoAutorizadoError, 403],
      [NoEncontradoError, 404],
      [ConflictoError, 409],
      [ReglaNegocioError, 422],
    ];
    const codigo = codigos.find(([clase]) => err instanceof clase)?.[1];
    if (codigo) {
      res.status(codigo).json({ error: (err as Error).message });
      return;
    }
    if ((err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'JSON inválido' });
      return;
    }
    log('error', 'Error no controlado', {
      servicio,
      ruta: req.originalUrl,
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Error interno' });
  };
}
