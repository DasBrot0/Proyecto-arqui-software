import type { RequestHandler } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

// Métricas en formato Prometheus expuestas en GET /metricas.
// En producción las mismas señales se publican en Amazon CloudWatch (vista 6.4).

export const registro = new Registry();
registro.setDefaultLabels({ servicio: 'svc-catalogo' });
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

// Búsqueda básica de respaldo (ESC-CAT-01): ok | saturada (bulkhead lleno) | error. Si sube,
// OpenSearch está caído y la búsqueda se sirve desde PostgreSQL.
export const busquedasBasicas = new Counter({
  name: 'catalogo_busqueda_basica_total',
  help: 'Búsquedas básicas de respaldo atendidas para svc-busqueda, por resultado',
  labelNames: ['resultado'] as const,
  registers: [registro],
});
