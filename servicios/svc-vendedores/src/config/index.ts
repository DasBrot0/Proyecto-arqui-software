// Variables de entorno de svc-vendedores (ver .env.example).
export const config = {
  puerto: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://qhatu:qhatu@localhost:5432/vendedores',
  rabbitmqUrl: process.env.RABBITMQ_URL ?? 'amqp://qhatu:qhatu@localhost:5672',
  // Caché del perfil (vendedor:perfil:{id}); sin REDIS_URL se lee siempre la base
  redisUrl: process.env.REDIS_URL,
  // En producción se lee de Secrets Manager (SECRETO_CLAVE_MAESTRA); aquí solo desarrollo
  claveMaestra: process.env.CLAVE_MAESTRA_DOCUMENTOS ?? '',
  diasPeriodoReclamo: Number(process.env.DIAS_PERIODO_RECLAMO ?? 7),
  // Adaptador de ProveedorIdentidad (ESC-VEN-10): simulado (por defecto) o http
  proveedorIdentidad: process.env.PROVEEDOR_IDENTIDAD ?? 'simulado',
  proveedorIdentidadUrl: process.env.PROVEEDOR_IDENTIDAD_URL ?? '',
  porcentajeFallasIdentidad: Number(process.env.PROVEEDOR_IDENTIDAD_FALLAS ?? 0),
  intervaloVerificacionMs: Number(process.env.INTERVALO_VERIFICACION_MS ?? 5000),
  intervaloOutboxMs: Number(process.env.INTERVALO_OUTBOX_MS ?? 5000), // cada 5 s (ADR-TAC-VEN-07)
};
