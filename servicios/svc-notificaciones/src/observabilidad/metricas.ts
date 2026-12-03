import { Counter, Registry, collectDefaultMetrics } from 'prom-client';

// Métricas en formato Prometheus expuestas en GET /metricas (el worker no tiene API pública).
export const registro = new Registry();
registro.setDefaultLabels({ servicio: 'svc-notificaciones' });
collectDefaultMetrics({ register: registro });

const notificaciones = new Counter({
  name: 'notificaciones_procesadas_total',
  help: 'Eventos procesados por el worker de notificaciones, por tipo y resultado',
  labelNames: ['tipo', 'resultado'] as const,
  registers: [registro],
});

const mensajes = new Counter({
  name: 'notificaciones_mensajes_enviados_total',
  help: 'Mensajes aceptados por el ambassador',
  labelNames: ['tipo'] as const,
  registers: [registro],
});

export function contarNotificacion(tipo: string, resultado: 'ok' | 'error', enviados: number) {
  notificaciones.inc({ tipo, resultado });
  if (enviados > 0) mensajes.inc({ tipo }, enviados);
}

// ESC-PED-02: eventos que agotaron los reintentos y quedaron en la DLQ (en AWS: alarma SNS)
const dlq = new Counter({
  name: 'notificaciones_dlq_total',
  help: 'Eventos enviados a la cola de fallidos tras agotar los intentos',
  labelNames: ['cola'] as const,
  registers: [registro],
});

export function contarDlq(cola: string) {
  dlq.inc({ cola });
}
