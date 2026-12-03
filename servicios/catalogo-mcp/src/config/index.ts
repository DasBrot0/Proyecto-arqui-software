export function leerConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    // 9200 solo en la red interna (en el host, 9200 es OpenSearch: no se publica)
    puerto: Number(env.PORT ?? 9200),
    busquedaUrl: env.BUSQUEDA_URL ?? 'http://localhost:3007',
    catalogoUrl: env.CATALOGO_URL ?? 'http://localhost:3000',
  };
}
