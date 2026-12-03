import type { RequestHandler } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

// Métricas en formato Prometheus expuestas en GET /metricas (en AWS se publican en CloudWatch).
export const registro = new Registry();
registro.setDefaultLabels({ servicio: 'svc-pagos' });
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

export const webhooksRechazados = new Counter({
  name: 'pagos_webhooks_rechazados_total',
  help: 'Webhooks de la pasarela rechazados por firma inválida o fuera de ventana (ESC-PAG-06)',
  labelNames: ['motivo'] as const,
  registers: [registro],
});

export const cobrosVerificacion = new Counter({
  name: 'pagos_cobros_verificacion_total',
  help: 'Cobros sin respuesta de la pasarela, resueltos por consulta o enviados a revisión manual (ESC-PAG-01)',
  labelNames: ['resultado'] as const,
  registers: [registro],
});

export const compensaciones = new Counter({
  name: 'pagos_compensaciones_total',
  help: 'Ejecuciones de compensaciones (reembolsos), por resultado',
  labelNames: ['resultado'] as const,
  registers: [registro],
});

export const medirSolicitudes: RequestHandler = (req, res, next) => {
  const fin = duracion.startTimer();
  res.on('finish', () => {
    const ruta = req.route ? req.baseUrl + req.route.path : 'no_encontrada';
    if (ruta === '/metricas') return;
    solicitudes.inc({ metodo: req.method, ruta, codigo: res.statusCode });
    fin({ metodo: req.method, ruta });
  });
  next();
};
