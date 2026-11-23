export function leerConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    puerto: Number(env.PORT ?? 3000),
    rabbitmqUrl: env.RABBITMQ_URL,
    opensearchUrl: env.OPENSEARCH_URL,
    catalogoUrl: env.CATALOGO_URL ?? 'http://localhost:3000',
  };
}
