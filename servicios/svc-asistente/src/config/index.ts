export function leerConfig(env: NodeJS.ProcessEnv = process.env) {
  const modelo = env.MODELO_LENGUAJE ?? 'simulado';
  if (modelo !== 'simulado' && modelo !== 'bedrock') {
    throw new Error('MODELO_LENGUAJE debe ser simulado o bedrock');
  }
  return {
    puerto: Number(env.PORT ?? 3000),
    // Puerto ModeloLenguaje (8.4): adaptador simulado determinista o Amazon Bedrock (Converse)
    modeloLenguaje: modelo as 'simulado' | 'bedrock',
    bedrockModeloId: env.BEDROCK_MODELO_ID ?? 'anthropic.claude-opus-5-5',
    // Interruptor de la funcionalidad: false → 503 (se apaga en el Cyber Wow)
    habilitado: (env.ASISTENTE_HABILITADO ?? 'true').toLowerCase() !== 'false',
    catalogoMcpUrl: env.CATALOGO_MCP_URL ?? 'http://localhost:9200/mcp',
    catalogoUrl: env.CATALOGO_URL ?? 'http://localhost:3000',
    // Sin REDIS_URL el límite por usuario se lleva en memoria (solo local)
    redisUrl: env.REDIS_URL,
  };
}
