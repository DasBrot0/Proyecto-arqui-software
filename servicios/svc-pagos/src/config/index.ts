import {
  TIEMPOS_COBRO,
  TIEMPOS_VERIFICACION,
  type TiemposCobro,
  type TiemposVerificacion,
} from '../dominio/casos-uso/cobros';

// Variables de entorno de svc-pagos y pagos-procesos. Los secretos (secreto del webhook, token de
// la pasarela) se inyectan como variables desde AWS Secrets Manager; nunca se escriben en el código.
export interface Configuracion {
  puerto: number;
  databaseUrl: string;
  rabbitmqUrl: string;
  diasPeriodoReclamo: number;
  tasaComisionPorDefecto: number;
  pasarelaAdaptador: 'simulada' | 'mercadopago';
  pasarelaSecretoWebhook: string;
  pasarelaSimuladaResultado: 'aprobado' | 'rechazado' | 'pendiente';
  pasarelaSimuladaWebhookUrl?: string;
  mercadopagoAccessToken?: string;
  intervaloCompensacionesMs: number;
  intervaloVerificacionMs: number;
  maxIntentosCompensacion: number;
  pasarelaSimuladaRetrasoCobroMs: number;
  tiemposCobro: TiemposCobro;
  tiemposVerificacion: TiemposVerificacion;
}

export function leerConfiguracion(env: NodeJS.ProcessEnv = process.env): Configuracion {
  const adaptador = env.PASARELA_ADAPTADOR === 'mercadopago' ? 'mercadopago' : 'simulada';
  const resultado = env.PASARELA_SIMULADA_RESULTADO;
  return {
    puerto: Number(env.PORT ?? 3000),
    databaseUrl: env.DATABASE_URL ?? 'postgres://qhatu:qhatu@localhost:5432/pagos',
    rabbitmqUrl: env.RABBITMQ_URL ?? 'amqp://qhatu:qhatu@localhost:5672',
    diasPeriodoReclamo: Number(env.DIAS_PERIODO_RECLAMO ?? 7),
    tasaComisionPorDefecto: Number(env.TASA_COMISION_POR_DEFECTO ?? 0.1),
    pasarelaAdaptador: adaptador,
    pasarelaSecretoWebhook: env.PASARELA_SECRETO_WEBHOOK ?? '',
    pasarelaSimuladaResultado:
      resultado === 'rechazado' || resultado === 'pendiente' ? resultado : 'aprobado',
    pasarelaSimuladaWebhookUrl: env.PASARELA_SIMULADA_WEBHOOK_URL || undefined,
    mercadopagoAccessToken: env.MERCADOPAGO_ACCESS_TOKEN || undefined,
    intervaloCompensacionesMs: Number(env.INTERVALO_COMPENSACIONES_MS ?? 30_000),
    intervaloVerificacionMs: Number(env.INTERVALO_VERIFICACION_MS ?? 30_000),
    maxIntentosCompensacion: Number(env.MAX_INTENTOS_COMPENSACION ?? 5),
    pasarelaSimuladaRetrasoCobroMs: Number(env.PASARELA_SIMULADA_RETRASO_COBRO_MS ?? 0),
    // ESC-PAG-01 (ADR-TAC-PAG-01): 10 s de espera al cargo, respuesta a Pedidos en 3 s como máximo,
    // consulta de pendientes con más de 30 s y revisión manual a los 5 min
    tiemposCobro: {
      tiempoLimiteMs: Number(env.COBRO_TIEMPO_LIMITE_MS ?? TIEMPOS_COBRO.tiempoLimiteMs),
      tiempoRespuestaMs: Number(env.COBRO_TIEMPO_RESPUESTA_MS ?? TIEMPOS_COBRO.tiempoRespuestaMs),
    },
    tiemposVerificacion: {
      antiguedadMs: Number(
        env.COBRO_ANTIGUEDAD_VERIFICACION_MS ?? TIEMPOS_VERIFICACION.antiguedadMs,
      ),
      tiempoMaximoMs: Number(
        env.COBRO_TIEMPO_MAXIMO_VERIFICACION_MS ?? TIEMPOS_VERIFICACION.tiempoMaximoMs,
      ),
    },
  };
}
