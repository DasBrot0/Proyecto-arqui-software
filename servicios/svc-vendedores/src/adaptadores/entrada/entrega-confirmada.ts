import type { Channel } from 'amqplib';
import type { ServicioResenas } from '../../dominio/resenas';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor } from './consumidor-eventos';

export const COLA_ENTREGAS = 'vendedores.entrega-confirmada';

// Adaptador EntregaConfirmada (ADR-TAC-VEN-08): habilita la reseña y la disputa del subpedido
export function consumirEntregas(
  canal: Channel,
  validador: ValidadorEventos,
  resenas: ServicioResenas,
) {
  return iniciarConsumidor(canal, {
    cola: COLA_ENTREGAS,
    validador,
    manejadores: {
      EntregaConfirmada: async (evento) => {
        await resenas.registrarEntrega(evento);
      },
    },
  });
}
