export function leerConfig(env: NodeJS.ProcessEnv = process.env) {
  const canal = env.CANAL_TIEMPO_REAL ?? 'local';
  if (canal !== 'local' && canal !== 'apigateway') {
    throw new Error('CANAL_TIEMPO_REAL debe ser local o apigateway');
  }
  if (canal === 'apigateway' && !env.APIGW_ENDPOINT_CONEXIONES) {
    throw new Error('CANAL_TIEMPO_REAL=apigateway requiere APIGW_ENDPOINT_CONEXIONES');
  }
  return {
    puerto: Number(env.PORT ?? 3000),
    // Puerto CanalTiempoReal (ADR-TRE-01)
    canal: canal as 'local' | 'apigateway',
    puertoWsLocal: Number(env.PUERTO_WS_LOCAL ?? 3010),
    apigwEndpointConexiones: env.APIGW_ENDPOINT_CONEXIONES,
    // Con ambos, $connect valida el JWT de Cognito; sin ellos confía en ?usuarioId= (solo local)
    cognitoUserPoolId: env.COGNITO_USER_POOL_ID,
    cognitoClientId: env.COGNITO_CLIENT_ID,
    redisUrl: env.REDIS_URL,
    rabbitmqUrl: env.RABBITMQ_URL,
  };
}
