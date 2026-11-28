import type { RequestHandler } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

// Métricas en formato Prometheus expuestas en GET /metricas.
// En producción las mismas señales se publican en Amazon CloudWatch (vista 6.4).

export const registro = new Registry();
registro.setDefaultLabels({ servicio: 'svc-tiempo-real' });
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

// Avisos en vivo por tipo de evento y resultado (enviado, desconectada, fallido, sin_destinatario)
const avisos = new Counter({
  name: 'tiempo_real_avisos_total',
  help: 'Mensajes enviados a conexiones WebSocket por tipo de evento y resultado',
  labelNames: ['tipo', 'resultado'] as const,
  registers: [registro],
});

export const conexiones = new Counter({
  name: 'tiempo_real_conexiones_total',
  help: 'Operaciones sobre conexiones WebSocket ($connect, $disconnect, ping, rechazada)',
  labelNames: ['operacion'] as const,
  registers: [registro],
});

export function contarAviso(
  tipo: string,
  r: { destinatarios: number; enviados: number; desconectadas: number; fallidos: number },
): void {
  if (!r.destinatarios) avisos.inc({ tipo, resultado: 'sin_destinatario' });
  if (r.enviados) avisos.inc({ tipo, resultado: 'enviado' }, r.enviados);
  if (r.desconectadas) avisos.inc({ tipo, resultado: 'desconectada' }, r.desconectadas);
  if (r.fallidos) avisos.inc({ tipo, resultado: 'fallido' }, r.fallidos);
}
