import express, { type ErrorRequestHandler } from 'express';
import { rutasAsistente } from './api/rutas';
import { AgenteCompra, type DependenciasAgente, type ObservadorAgente } from './dominio/agente';
import { log } from './observabilidad/log';
import {
  herramientas,
  medirSolicitudes,
  productosDescartados,
  registro,
  tokens,
} from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

// Métricas y logs de cada herramienta (argumentos sí; el mensaje del usuario nunca)
export const observadorMetricas: ObservadorAgente = {
  herramienta: (nombre, argumentos, ms, esError) => {
    herramientas.inc({ herramienta: nombre });
    log('info', 'Herramienta llamada', { herramienta: nombre, argumentos, ms, esError });
  },
  tokens: (entrada, salida) => {
    tokens.inc({ tipo: 'entrada' }, entrada);
    tokens.inc({ tipo: 'salida' }, salida);
  },
  descartados: (n) => productosDescartados.inc(n),
};

export function crearApp(deps: DependenciasAgente) {
  const agente = new AgenteCompra({ observador: observadorMetricas, ...deps });
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use(medirSolicitudes);
  app.use(rutasSalud());

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  app.use('/v1/asistente', rutasAsistente(agente));

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'JSON inválido' });
      return;
    }
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);
  return app;
}
