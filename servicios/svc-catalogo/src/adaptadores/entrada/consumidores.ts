import type { Channel } from 'amqplib';
import type {
  DatosPagoConfirmado,
  DatosPedidoCancelado,
  DatosVendedorSuspendido,
  ReaccionesCatalogo,
} from '../../dominio/casos-uso/eventos-entrantes';
import type { EventoDominio } from '../../dominio/eventos';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor } from './consumidor-eventos';

// Colas del catálogo (6.3): `catalogo.vendedor-suspendido` (adaptador VendedorSuspendido,
// ESC-CAT-08, ADR-TAC-CAT-08) y
// `catalogo.stock` (consumidor de stock: PagoConfirmado y PedidoCancelado).
export const COLA_VENDEDOR_SUSPENDIDO = 'catalogo.vendedor-suspendido';
export const COLA_STOCK = 'catalogo.stock';

export async function iniciarConsumidoresCatalogo(
  canal: Channel,
  reacciones: ReaccionesCatalogo,
  validador: ValidadorEventos,
): Promise<void> {
  await iniciarConsumidor(canal, {
    cola: COLA_STOCK,
    validador,
    manejadores: {
      PagoConfirmado: async (e) => {
        await reacciones.pagoConfirmado(e as unknown as EventoDominio<DatosPagoConfirmado>);
      },
      PedidoCancelado: async (e) => {
        await reacciones.pedidoCancelado(e as unknown as EventoDominio<DatosPedidoCancelado>);
      },
    },
  });
  await iniciarConsumidor(canal, {
    cola: COLA_VENDEDOR_SUSPENDIDO,
    validador,
    manejadores: {
      VendedorSuspendido: async (e) => {
        await reacciones.vendedorSuspendido(e as unknown as EventoDominio<DatosVendedorSuspendido>);
      },
    },
  });
}
