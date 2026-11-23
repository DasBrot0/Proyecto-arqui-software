import type { Channel } from 'amqplib';
import type { DatosProductoActualizado, Indexador } from '../../dominio/casos-uso';
import type { EventoDominio } from '../../dominio/eventos';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor } from './consumidor-eventos';

// Cola del indexador (6.3): `busqueda.producto-actualizado`, con su DLQ.
export const COLA_INDEXADOR = 'busqueda.producto-actualizado';

export function iniciarIndexador(
  canal: Channel,
  indexador: Indexador,
  validador: ValidadorEventos,
): Promise<void> {
  return iniciarConsumidor(canal, {
    cola: COLA_INDEXADOR,
    validador,
    prefetch: 20,
    manejadores: {
      ProductoActualizado: async (e) => {
        await indexador.productoActualizado(
          e as unknown as EventoDominio<DatosProductoActualizado>,
        );
      },
    },
  });
}
