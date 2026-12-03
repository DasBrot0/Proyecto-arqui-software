import os from 'node:os';
import path from 'node:path';

// Variables de entorno (en AWS las credenciales llegan desde Secrets Manager como variables).
export function leerConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    puerto: Number(env.PORT ?? 3000),
    databaseUrl: env.DATABASE_URL,
    rabbitmqUrl: env.RABBITMQ_URL,
    redisUrl: env.REDIS_URL,
    porcentajeFallas: Number(env.PORCENTAJE_FALLAS ?? 0),
    cargasDirectorio: env.CARGAS_DIRECTORIO ?? path.join(os.tmpdir(), 'qhatu-cargas'),
    intervaloOutboxMs: Number(env.INTERVALO_OUTBOX_MS ?? 1000),
    intervaloWorkerMs: Number(env.INTERVALO_WORKER_MS ?? 2000),
  };
}

export type Config = ReturnType<typeof leerConfig>;
