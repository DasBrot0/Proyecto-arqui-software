export function leerConfig(env: NodeJS.ProcessEnv = process.env) {
  const generador = env.GENERADOR_EMBEDDINGS ?? 'simulado';
  if (generador !== 'simulado' && generador !== 'bedrock') {
    throw new Error('GENERADOR_EMBEDDINGS debe ser simulado o bedrock');
  }
  return {
    puerto: Number(env.PORT ?? 3000),
    rabbitmqUrl: env.RABBITMQ_URL,
    opensearchUrl: env.OPENSEARCH_URL,
    catalogoUrl: env.CATALOGO_URL ?? 'http://localhost:3000',
    // Copia de los resultados para la degradación en cascada (ESC-CAT-01); sin ella, en memoria
    redisUrl: env.REDIS_URL,
    // Puerto GeneradorEmbeddings (ADR-CAT-10)
    generadorEmbeddings: generador as 'simulado' | 'bedrock',
    bedrockEmbeddingsModeloId: env.BEDROCK_EMBEDDINGS_MODELO_ID ?? 'amazon.titan-embed-text-v2:0',
  };
}
