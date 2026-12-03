import type { Channel } from 'amqplib';

// Topología común de RabbitMQ (ADR-GLO-03): exchange topic `qhatu.eventos`, una cola durable
// por consumidor y su cola de mensajes fallidos `<cola>.dlq` a través de `qhatu.eventos.dlx`.
export const EXCHANGE_EVENTOS = 'qhatu.eventos';
export const EXCHANGE_FALLIDOS = 'qhatu.eventos.dlx';

export async function declararExchange(canal: Channel): Promise<void> {
  await canal.assertExchange(EXCHANGE_EVENTOS, 'topic', { durable: true });
  await canal.assertExchange(EXCHANGE_FALLIDOS, 'direct', { durable: true });
}

export async function declararCola(
  canal: Channel,
  cola: string,
  clavesRuteo: string[],
  argumentos: Record<string, unknown> = {},
): Promise<void> {
  await declararExchange(canal);
  const dlq = `${cola}.dlq`;
  await canal.assertQueue(dlq, { durable: true });
  await canal.bindQueue(dlq, EXCHANGE_FALLIDOS, cola);
  await canal.assertQueue(cola, {
    durable: true,
    deadLetterExchange: EXCHANGE_FALLIDOS,
    deadLetterRoutingKey: cola,
    arguments: argumentos,
  });
  for (const clave of clavesRuteo) {
    await canal.bindQueue(cola, EXCHANGE_EVENTOS, clave);
  }
}
