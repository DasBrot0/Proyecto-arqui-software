import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

// Métricas uniformes de todas las llamadas salientes (GET /metricas).
export const registro = new Registry();
registro.setDefaultLabels({ servicio: 'notificaciones-ambassador' });
collectDefaultMetrics({ register: registro });

export const envios = new Counter({
  name: 'ambassador_envios_total',
  help: 'Mensajes procesados por canal y resultado',
  labelNames: ['canal', 'resultado'] as const,
  registers: [registro],
});

export const reintentos = new Counter({
  name: 'ambassador_reintentos_total',
  help: 'Reintentos hacia el proveedor por canal',
  labelNames: ['canal'] as const,
  registers: [registro],
});

export const duracion = new Histogram({
  name: 'ambassador_duracion_segundos',
  help: 'Duración de la llamada al proveedor (incluye reintentos)',
  labelNames: ['canal'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
  registers: [registro],
});

export const circuitoAbierto = new Gauge({
  name: 'ambassador_circuito_abierto',
  help: '1 si el interruptor del proveedor está abierto, 0.5 semiabierto, 0 cerrado',
  labelNames: ['canal'] as const,
  registers: [registro],
});
