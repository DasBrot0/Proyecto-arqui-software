import type { Channel } from 'amqplib';
import type { SagaCompra } from '../../dominio/casos-uso/saga-compra';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor } from './consumidor-eventos';

// Colas de svc-pedidos:
// - `pedidos.pago`: PagoConfirmado.v1 y PagoRechazado.v1 (ADR-TAC-PED-07)
// - `pedidos.eventos`: EntregaConfirmada.v1 y ReembolsoEmitido.v1
export async function iniciarConsumidores(
  canal: Channel,
  saga: SagaCompra,
  validador: ValidadorEventos,
): Promise<void> {
  await iniciarConsumidor(canal, {
    cola: 'pedidos.pago',
    validador,
    manejadores: {
      PagoConfirmado: (e) => saga.alConfirmarPago(e),
      PagoRechazado: (e) => saga.alRechazarPago(e),
    },
  });
  await iniciarConsumidor(canal, {
    cola: 'pedidos.eventos',
    validador,
    manejadores: {
      EntregaConfirmada: (e) => saga.alConfirmarEntrega(e),
      ReembolsoEmitido: (e) => saga.alEmitirReembolso(e),
    },
  });
}
