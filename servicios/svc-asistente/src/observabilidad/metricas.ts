import type { RequestHandler } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

// Métricas en formato Prometheus expuestas en GET /metricas.
// En producción las mismas señales se publican en Amazon CloudWatch (vista 6.4).

export const registro = new Registry();
registro.setDefaultLabels({ servicio: 'svc-asistente' });
collectDefaultMetrics({ register: registro });

const solicitudes = new Counter({
  name: 'http_solicitudes_total',
  help: 'Solicitudes HTTP atendidas, por método, ruta y código de respuesta',
  labelNames: ['metodo', 'ruta', 'codigo'] as const,
  registers: [registro],
});

const duracion = new Histogram({
  name: 'http_duracion_segundos',
  help: 'Duración de las solicitudes HTTP en segundos',
  labelNames: ['metodo', 'ruta'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.3, 0.5, 1, 2],
  registers: [registro],
});

export const medirSolicitudes: RequestHandler = (req, res, next) => {
  const fin = duracion.startTimer();
  res.on('finish', () => {
    // Se usa la ruta declarada (no la URL) para no crear una serie por cada id
    const ruta = req.route ? req.baseUrl + req.route.path : 'no_encontrada';
    if (ruta === '/metricas') return;
    solicitudes.inc({ metodo: req.method, ruta, codigo: res.statusCode });
    fin({ metodo: req.method, ruta });
  });
  next();
};

// Métricas del asistente (8.4, trazabilidad). Alarma: p95 de asistente_duracion_segundos > 8 s.
export const consultas = new Counter({
  name: 'asistente_consultas_total',
  help: 'Consultas al asistente por resultado (ok, limite, tiempo_agotado, deshabilitado, error_modelo, ...)',
  labelNames: ['resultado'] as const,
  registers: [registro],
});

export const herramientas = new Counter({
  name: 'asistente_herramientas_total',
  help: 'Llamadas a herramientas MCP por herramienta',
  labelNames: ['herramienta'] as const,
  registers: [registro],
});

export const productosDescartados = new Counter({
  name: 'asistente_productos_descartados_total',
  help: 'productoId propuestos por el modelo y descartados por la validación contra svc-catalogo',
  registers: [registro],
});

export const duracionConsulta = new Histogram({
  name: 'asistente_duracion_segundos',
  help: 'Duración de cada consulta al asistente en segundos',
  labelNames: ['resultado'] as const,
  buckets: [0.5, 1, 2, 4, 6, 8, 10, 15, 20],
  registers: [registro],
});

export const tokens = new Counter({
  name: 'asistente_tokens_total',
  help: 'Tokens del modelo de lenguaje por tipo (entrada, salida)',
  labelNames: ['tipo'] as const,
  registers: [registro],
});

export const limitadorFallas = new Counter({
  name: 'asistente_limitador_fallas_total',
  help: 'Consultas permitidas sin límite porque Redis no respondió (fail-open)',
  registers: [registro],
});
