import express, { type ErrorRequestHandler } from 'express';
import { ErrorProveedor, MensajeInvalidoError, validarMensaje } from './dominio/mensaje';
import { CircuitoAbiertoError, type EnviadorResiliente } from './enviador';
import { log } from './observabilidad/log';
import { registro } from './observabilidad/metricas';
import { LimiteTasaError } from './resiliencia/politicas';

// API local del ambassador: solo escucha dentro de la tarea (localhost:9100).
// ESC-PED-02 · patrón Ambassador (8.1): 503 con el circuito abierto → el worker reencola.
export function crearApp(enviador: EnviadorResiliente) {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/salud', (_req, res) => {
    res.json({ estado: 'ok', circuitos: enviador.estado() });
  });

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  app.post('/v1/mensajes', async (req, res) => {
    const resultado = await enviador.enviar(validarMensaje(req.body));
    res.json(resultado);
  });

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof MensajeInvalidoError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof LimiteTasaError) {
      res.setHeader('Retry-After', String(err.reintentarEnSegundos));
      res.status(429).json({ error: 'limite_tasa' });
      return;
    }
    if (err instanceof CircuitoAbiertoError) {
      res.status(503).json({ error: 'circuito_abierto' });
      return;
    }
    if (err instanceof ErrorProveedor && !err.reintentable) {
      res.status(422).json({ error: 'rechazado_por_proveedor', detalle: err.message });
      return;
    }
    log('error', 'Falla del proveedor tras los reintentos', {
      ruta: req.originalUrl,
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(502).json({ error: 'proveedor_no_disponible' });
  };
  app.use(manejarErrores);
  return app;
}
