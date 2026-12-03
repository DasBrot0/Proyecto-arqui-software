import { randomUUID } from 'node:crypto';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import {
  CourierApiSimulado,
  CourierArchivo,
} from '../../src/adaptadores/salida/couriers/adaptadores-simulados';
import { FachadaCourier } from '../../src/adaptadores/salida/couriers/fachada-courier';
import { AlmacenLogisticaMemoria } from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { ServicioCotizacion } from '../../src/dominio/cotizacion';
import { ServicioEnvios } from '../../src/dominio/envios';
import { crearEvento } from '../../src/dominio/eventos';

export const validador = new ValidadorEventos();

export function entorno(fallasRapido = 0) {
  const almacen = new AlmacenLogisticaMemoria(validador);
  const rapido = new CourierApiSimulado('RAP', fallasRapido, 0, () => 0);
  const andino = new CourierApiSimulado('AND');
  const fachada = new FachadaCourier(
    { 'courier-rapido': rapido, 'courier-andino': andino },
    new CourierArchivo(),
    { timeout: 1000, errorThresholdPercentage: 50, resetTimeout: 60_000, volumeThreshold: 1 },
  );
  const envios = new ServicioEnvios(almacen, fachada, new CifradorAesGcm(randomUUID()));
  return { almacen, rapido, andino, fachada, envios, cotizacion: new ServicioCotizacion(almacen) };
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
