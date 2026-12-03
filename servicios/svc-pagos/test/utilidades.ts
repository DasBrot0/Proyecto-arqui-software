import { randomUUID } from 'node:crypto';
import { AlmacenPagosMemoria } from '../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../src/adaptadores/salida/mensajeria/validador-eventos';
import { PasarelaSimulada } from '../src/adaptadores/salida/pasarela/pasarela-simulada';
import { crearCasosUso } from '../src/composicion';
import { crearEvento } from '../src/dominio/eventos';

export const validador = new ValidadorEventos();

export const PEDIDO = '11111111-1111-4111-8111-111111111111';
export const SUB_A = '22222222-2222-4222-8222-222222222222';
export const SUB_B = '33333333-3333-4333-8333-333333333333';
export const VEND_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const VEND_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const PROD_1 = '44444444-4444-4444-8444-444444444444';
export const PROD_2 = '55555555-5555-4555-8555-555555555555';
export const COMPRADOR = '66666666-6666-4666-8666-666666666666';

// Pedido de S/ 150.00: 100.00 del vendedor A y 50.00 del vendedor B
export function cuerpoCobro(pedidoId = PEDIDO) {
  return {
    pedidoId,
    monto: '150.00',
    moneda: 'PEN',
    compradorId: COMPRADOR,
    subpedidos: [
      {
        subpedidoId: SUB_A,
        vendedorId: VEND_A,
        monto: '100.00',
        items: [
          { productoId: PROD_1, cantidad: 2 },
          { productoId: PROD_2, cantidad: 1 },
        ],
      },
      {
        subpedidoId: SUB_B,
        vendedorId: VEND_B,
        monto: '50.00',
        items: [{ productoId: PROD_1, cantidad: 1 }],
      },
    ],
  };
}

export function crearEntorno(opciones: { fallarReembolsos?: number } = {}) {
  const almacen = new AlmacenPagosMemoria(validador);
  const pasarela = new PasarelaSimulada({ resultado: 'aprobado', ...opciones });
  const casos = crearCasosUso(almacen, pasarela, {
    tasaComisionPorDefecto: 0.1,
    diasPeriodoReclamo: 7,
    maxIntentosCompensacion: 3,
  });
  return { almacen, pasarela, casos };
}

// Cobro iniciado y confirmado por la pasarela
export async function pedidoPagado(entorno: ReturnType<typeof crearEntorno>) {
  const { cobro } = await entorno.casos.iniciarCobro.ejecutar(PEDIDO, cuerpoCobro());
  const actual = await entorno.almacen.ejecutar((tx) => tx.cobros.buscarPorId(cobro.id));
  await entorno.casos.confirmarPago.desdePasarela(actual!.referenciaPasarela!);
  return actual!;
}

export function evento<T>(tipo: string, productor: string, datos: T) {
  const e = crearEvento(tipo, productor, datos, PEDIDO);
  validador.validar(e); // los eventos de prueba cumplen el contrato
  return e;
}

export const entrega = (subpedidoId: string, entregadoEn: Date) =>
  evento('EntregaConfirmada', 'svc-logistica', {
    subpedidoId,
    pedidoId: PEDIDO,
    vendedorId: subpedidoId === SUB_A ? VEND_A : VEND_B,
    entregadoEn: entregadoEn.toISOString(),
    evidencia: { tipo: 'foto' as const, ref: 's3://evidencias/1.jpg' },
  });

export const disputaAbierta = (subpedidoId: string) =>
  evento('DisputaAbierta', 'svc-vendedores', {
    disputaId: randomUUID(),
    subpedidoId,
    vendedorId: VEND_A,
    motivo: 'producto dañado',
    abiertaEn: new Date().toISOString(),
  });

export const disputaResuelta = (
  subpedidoId: string,
  resolucion: 'a_favor_comprador' | 'a_favor_vendedor' | 'parcial',
  montoReembolso?: string,
) =>
  evento('DisputaResuelta', 'svc-vendedores', {
    disputaId: randomUUID(),
    subpedidoId,
    vendedorId: VEND_A,
    resolucion,
    ...(montoReembolso ? { montoReembolso } : {}),
  });

export const pedidoCancelado = () =>
  evento('PedidoCancelado', 'svc-pedidos', {
    pedidoId: PEDIDO,
    motivo: 'el vendedor no despachó a tiempo',
    canceladoEn: new Date().toISOString(),
  });

export const DIA = 24 * 60 * 60 * 1000;
