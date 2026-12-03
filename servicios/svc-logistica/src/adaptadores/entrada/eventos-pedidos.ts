import type { Channel } from 'amqplib';
import type { ServicioEnvios } from '../../dominio/envios';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor } from './consumidor-eventos';

export const COLA_SUBPEDIDOS = 'logistica.subpedido-creado';
export const COLA_CANCELACIONES = 'logistica.pedido-cancelado';

// Consumidor de subpedidos (6.3): SubpedidoCreado asigna courier; PedidoCancelado anula el envío
export async function consumirEventosPedidos(
  canal: Channel,
  validador: ValidadorEventos,
  envios: ServicioEnvios,
) {
  await iniciarConsumidor(canal, {
    cola: COLA_SUBPEDIDOS,
    validador,
    manejadores: {
      SubpedidoCreado: async (evento) => {
        await envios.alCrearSubpedido(evento);
      },
    },
  });
  await iniciarConsumidor(canal, {
    cola: COLA_CANCELACIONES,
    validador,
    manejadores: {
      PedidoCancelado: async (evento) => {
        await envios.alCancelarPedido(evento);
      },
    },
  });
}
