// Variables de entorno de svc-notificaciones (ver .env.example). Las credenciales de WhatsApp y
// SES NO están aquí: solo las conoce el ambassador.
export const config = {
  puerto: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://qhatu:qhatu@localhost:5432/pedidos',
  rabbitmqUrl: process.env.RABBITMQ_URL ?? 'amqp://qhatu:qhatu@localhost:5672',
  pedidosUrl: process.env.PEDIDOS_URL ?? 'http://localhost:3002',
  ambassadorUrl: process.env.AMBASSADOR_URL ?? 'http://localhost:9100',
};
