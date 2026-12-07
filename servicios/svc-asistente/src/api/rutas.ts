import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { AgenteCompra } from '../dominio/agente';
import {
  AsistenteDeshabilitadoError,
  HerramientasNoDisponiblesError,
  LimiteExcedidoError,
  ModeloNoDisponibleError,
  NoAutenticadoError,
  SolicitudInvalidaError,
  TiempoAgotadoError,
  type ResultadoMetrica,
} from '../dominio/modelo';
import { log } from '../observabilidad/log';
import { consultas, duracionConsulta } from '../observabilidad/metricas';

// Traducción de los errores del dominio a HTTP (contratos/apis/asistente.v1.yaml)
const ERRORES: [new (...a: never[]) => Error, number, ResultadoMetrica, string][] = [
  [SolicitudInvalidaError, 400, 'invalida', ''],
  [NoAutenticadoError, 401, 'invalida', 'Falta el usuario autenticado'],
  [LimiteExcedidoError, 429, 'limite', 'Superaste las 10 consultas por minuto; espera un momento'],
  [AsistenteDeshabilitadoError, 503, 'deshabilitado', 'El asistente no está disponible'],
  [ModeloNoDisponibleError, 503, 'error_modelo', 'El asistente no está disponible'],
  [HerramientasNoDisponiblesError, 503, 'error_herramientas', 'El asistente no está disponible'],
  [TiempoAgotadoError, 504, 'tiempo_agotado', 'La consulta tardó demasiado; inténtalo de nuevo'],
];

// El usuario se registra como hash: los logs no guardan identificadores ni el texto del mensaje
const hashUsuario = (id: string | undefined) =>
  id ? createHash('sha256').update(id).digest('hex').slice(0, 16) : undefined;

export function rutasAsistente(agente: AgenteCompra): Router {
  const router = Router();

  // Estado del asistente para la web: con ASISTENTE_HABILITADO=false el panel no se muestra
  // (ESC-ASI-05). Sin usuario: no toca Redis, el límite ni el modelo.
  router.get('/estado', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ habilitado: agente.estaHabilitado() });
  });

  // El API Gateway valida el JWT de Cognito y reenvía el usuario en X-Usuario-Id
  router.post('/consultas', async (req, res) => {
    const consultaId = randomUUID(); // viaja como correlationId a MCP y a las APIs internas
    const usuarioId = req.header('X-Usuario-Id') ?? undefined;
    const mensaje = req.body?.mensaje;
    const inicio = Date.now();
    res.setHeader('X-Correlation-Id', consultaId);
    let resultado: ResultadoMetrica = 'ok';
    try {
      const r = await agente.consultar({ mensaje, usuarioId, consultaId });
      res.json(r);
      log('info', 'Consulta al asistente', {
        consultaId,
        usuario: hashUsuario(usuarioId),
        longitudMensaje: typeof mensaje === 'string' ? mensaje.length : 0,
        herramientas: r.herramientasUsadas,
        productos: r.productos.length,
        resultado,
        ms: Date.now() - inicio,
      });
    } catch (err) {
      const fila = ERRORES.find(([tipo]) => err instanceof tipo);
      if (!fila) throw err;
      const [, codigo, res_, texto] = fila;
      resultado = res_;
      if (codigo === 429) res.setHeader('Retry-After', '60');
      res.status(codigo).json({ error: texto || (err as Error).message });
      log(codigo >= 500 ? 'warn' : 'info', 'Consulta al asistente no atendida', {
        consultaId,
        usuario: hashUsuario(usuarioId),
        resultado,
        detalle: codigo >= 500 ? String(err) : undefined,
        ms: Date.now() - inicio,
      });
    } finally {
      consultas.inc({ resultado });
      duracionConsulta.observe({ resultado }, (Date.now() - inicio) / 1000);
    }
  });

  return router;
}
