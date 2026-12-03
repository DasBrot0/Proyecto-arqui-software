// Variables de entorno de svc-logistica y logistica-importador (ver .env.example).
export const config = {
  puerto: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://qhatu:qhatu@localhost:5432/logistica',
  rabbitmqUrl: process.env.RABBITMQ_URL ?? 'amqp://qhatu:qhatu@localhost:5672',
  // En producción se leen de Secrets Manager (SECRETO_COURIERS); aquí solo desarrollo
  claveMaestra: process.env.CLAVE_MAESTRA_DATOS ?? '',
  secretosWebhook: process.env.SECRETOS_WEBHOOK_COURIERS ?? '',
  // Palancas de demo (ESC-LOG-01): % de caídas simuladas de todos los couriers con API y, encima,
  // por courier: "courier-provincia=100,courier-rapido=0"
  porcentajeFallasCouriers: Number(process.env.COURIERS_PORCENTAJE_FALLAS ?? 0),
  fallasPorCourier: process.env.COURIERS_FALLAS ?? '',
  // ADR-TAC-LOG-05: ventana de la marca de tiempo del webhook (5 min)
  ventanaFirmaSegundos: Number(process.env.WEBHOOK_VENTANA_SEGUNDOS ?? 300),
  // ADR-TAC-LOG-04: mensajes sin confirmar por consumidor de la cola de estados
  prefetchEstados: Number(process.env.PREFETCH_ESTADOS ?? 20),
  intervaloOutboxMs: Number(process.env.INTERVALO_OUTBOX_MS ?? 5000), // cada 5 s (ADR-LOG-02)
  intervaloReintentoGuiasMs: Number(process.env.INTERVALO_REINTENTO_GUIAS_MS ?? 60_000),
  importadorDirectorio: process.env.IMPORTADOR_DIRECTORIO ?? './archivos-couriers',
};
