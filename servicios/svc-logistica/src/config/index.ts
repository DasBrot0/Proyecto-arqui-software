// Variables de entorno de svc-logistica y logistica-importador (ver .env.example).
export const config = {
  puerto: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://qhatu:qhatu@localhost:5432/logistica',
  rabbitmqUrl: process.env.RABBITMQ_URL ?? 'amqp://qhatu:qhatu@localhost:5672',
  // En producción se leen de Secrets Manager (SECRETO_COURIERS); aquí solo desarrollo
  claveMaestra: process.env.CLAVE_MAESTRA_DATOS ?? '',
  secretosWebhook: process.env.SECRETOS_WEBHOOK_COURIERS ?? '',
  porcentajeFallasCouriers: Number(process.env.COURIERS_PORCENTAJE_FALLAS ?? 0),
  intervaloOutboxMs: Number(process.env.INTERVALO_OUTBOX_MS ?? 5000), // cada 5 s (ADR-LOG-02)
  intervaloReintentoGuiasMs: Number(process.env.INTERVALO_REINTENTO_GUIAS_MS ?? 60_000),
  importadorDirectorio: process.env.IMPORTADOR_DIRECTORIO ?? './archivos-couriers',
};
