// Variables de entorno de svc-pedidos (ver .env.example).
function tarifasRespaldo(texto: string | undefined): Record<string, string> {
  // Formato: "Miraflores=10.00,Surco=12.00"
  const tarifas: Record<string, string> = {};
  for (const par of (texto ?? '').split(',').filter(Boolean)) {
    const [distrito, tarifa] = par.split('=');
    if (distrito && tarifa) tarifas[distrito.trim()] = tarifa.trim();
  }
  return tarifas;
}

export const config = {
  puerto: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://qhatu:qhatu@localhost:5432/pedidos',
  rabbitmqUrl: process.env.RABBITMQ_URL ?? 'amqp://qhatu:qhatu@localhost:5672',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  catalogoUrl: process.env.CATALOGO_URL ?? 'http://localhost:3000',
  logisticaUrl: process.env.LOGISTICA_URL ?? 'http://localhost:3004',
  pagosUrl: process.env.PAGOS_URL ?? 'http://localhost:3005',
  distritoOrigen: process.env.DISTRITO_ORIGEN ?? 'Lima',
  tarifasRespaldo: tarifasRespaldo(process.env.TARIFAS_RESPALDO),
  tarifaRespaldoPorDefecto: process.env.TARIFA_RESPALDO_POR_DEFECTO ?? '15.00',
};

export { tarifasRespaldo };
