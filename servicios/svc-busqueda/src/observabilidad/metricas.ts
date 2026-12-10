import type { RequestHandler } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

// Métricas en formato Prometheus expuestas en GET /metricas.
// En producción las mismas señales se publican en Amazon CloudWatch (vista 6.4).

export const registro = new Registry();
registro.setDefaultLabels({ servicio: 'svc-busqueda' });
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

// Llamadas al generador de embeddings por uso (indexacion | consulta) y resultado
// (ok | error | sin_generador). Un aumento de `error` indica que se indexa sin vector (ESC-CAT-14).
export const embeddings = new Counter({
  name: 'busqueda_embeddings_total',
  help: 'Llamadas al generador de embeddings por uso y resultado',
  labelNames: ['uso', 'resultado'] as const,
  registers: [registro],
});

// Degradación en cascada (ESC-CAT-01; docs/busqueda/README.md): qué nivel respondió cuando
// OpenSearch no lo hizo. cache = última copia buena; basico = PostgreSQL (svc-catalogo);
// sin_respaldo = ninguno, 503 y navegación por categorías.
export const busquedasDegradadas = new Counter({
  name: 'busqueda_degradada_total',
  help: 'Búsquedas respondidas sin OpenSearch, por nivel de la cascada',
  labelNames: ['nivel'] as const,
  registers: [registro],
});
