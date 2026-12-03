// Log estructurado en una línea JSON para que CloudWatch Logs / Loki puedan filtrarlo.
export const SERVICIO = 'svc-notificaciones';

export function log(
  nivel: 'info' | 'warn' | 'error',
  mensaje: string,
  extra: Record<string, unknown> = {},
): void {
  const linea = JSON.stringify({
    nivel,
    servicio: SERVICIO,
    mensaje,
    ...extra,
    fecha: new Date().toISOString(),
  });
  if (nivel === 'error') console.error(linea);
  else console.log(linea);
}
