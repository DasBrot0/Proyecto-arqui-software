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
  };
}
