import { randomUUID } from 'node:crypto';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import {
  CourierApiSimulado,
  CourierArchivo,
} from '../../src/adaptadores/salida/couriers/adaptadores-simulados';
import {
  FachadaCourier,
  type OpcionesInterruptor,
} from '../../src/adaptadores/salida/couriers/fachada-courier';
import { webhookAndino } from '../../src/adaptadores/salida/couriers/formatos-webhook';
import { AlmacenLogisticaMemoria } from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { ServicioCotizacion } from '../../src/dominio/cotizacion';
import { ServicioEnvios } from '../../src/dominio/envios';
import { crearEvento } from '../../src/dominio/eventos';

export const validador = new ValidadorEventos();

const INTERRUPTOR_PRUEBAS: OpcionesInterruptor = {
  timeout: 1000,
  errorThresholdPercentage: 50,
  resetTimeout: 60_000,
  volumeThreshold: 1,
};

export function entorno(
  fallasRapido = 0,
  fallasProvincia = 0,
  interruptor: OpcionesInterruptor | 'produccion' = INTERRUPTOR_PRUEBAS,
) {
  const almacen = new AlmacenLogisticaMemoria(validador);
  const rapido = new CourierApiSimulado('RAP', fallasRapido, 0, () => 0);
  const andino = new CourierApiSimulado('AND', 0, 0, Math.random, webhookAndino);
  const provincia = new CourierApiSimulado('PRV', fallasProvincia, 0, () => 0);
  const fachada = new FachadaCourier(
    { 'courier-rapido': rapido, 'courier-andino': andino, 'courier-provincia': provincia },
    new CourierArchivo(),
    interruptor === 'produccion' ? undefined : interruptor,
  );
  const envios = new ServicioEnvios(almacen, fachada, new CifradorAesGcm(randomUUID()));
  return {
    almacen,
    rapido,
    andino,
    provincia,
    fachada,
    envios,
    cotizacion: new ServicioCotizacion(almacen),
  };
}

export function subpedidoCreado(distrito = 'Miraflores', extra: Record<string, unknown> = {}) {
  const evento = crearEvento(
    'SubpedidoCreado',
    'svc-pedidos',
    {
      subpedidoId: randomUUID(),
      pedidoId: randomUUID(),
      vendedorId: randomUUID(),
      compradorId: randomUUID(),
      direccionEntrega: { distrito, direccion: 'Av. Larco 123' },
      items: [{ productoId: randomUUID(), cantidad: 2 }],
      ...extra,
    },
    'PED-1',
  );
  validador.validar(evento);
  return evento;
}

export function pedidoCancelado(pedidoId: string) {
  return crearEvento(
    'PedidoCancelado',
    'svc-pedidos',
    { pedidoId, motivo: 'comprador', canceladoEn: new Date().toISOString() },
    pedidoId,
  );
}
