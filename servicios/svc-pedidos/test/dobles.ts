import { ValidadorEventos } from '../src/adaptadores/salida/mensajeria/validador-eventos';
import {
  AlmacenPedidosMemoria,
  CarritoMemoria,
} from '../src/adaptadores/salida/memoria/pedidos-memoria';
import { CasosUsoCarrito } from '../src/dominio/casos-uso/carrito';
import { Checkout } from '../src/dominio/casos-uso/checkout';
import { SagaCompra } from '../src/dominio/casos-uso/saga-compra';
import { MaquinaEstados } from '../src/dominio/estados';
import type {
  CatalogoPreciosStock,
  CotizadorEnvios,
  PrecioStock,
  ResultadoCobro,
  ServicioCobros,
  SolicitudCobro,
} from '../src/dominio/puertos';

export const COMPRADOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const OTRO = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const VENDEDOR_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const VENDEDOR_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
export const PROD_1 = '11111111-1111-4111-8111-111111111111';
export const PROD_2 = '22222222-2222-4222-8222-222222222222';
export const PROD_3 = '33333333-3333-4333-8333-333333333333';

export class CatalogoFalso implements CatalogoPreciosStock {
  precios: PrecioStock[] = [
    {
      productoId: PROD_1,
      vendedorId: VENDEDOR_A,
      precio: '59.90',
      stockDisponible: 10,
      estado: 'disponible',
    },
    {
      productoId: PROD_2,
      vendedorId: VENDEDOR_A,
      precio: '10.00',
      stockDisponible: 3,
      estado: 'disponible',
    },
    {
      productoId: PROD_3,
      vendedorId: VENDEDOR_B,
      precio: '120.00',
      stockDisponible: 1,
      estado: 'disponible',
    },
  ];

  async consultar(ids: string[]): Promise<PrecioStock[]> {
    return this.precios.filter((p) => ids.includes(p.productoId));
  }
}

export class CotizadorFalso implements CotizadorEnvios {
  async cotizar() {
    return { costoCentimos: 1250, plazoDias: 2 };
  }
}

export class CobrosFalso implements ServicioCobros {
  solicitudes: SolicitudCobro[] = [];
  fallar = false;

  async iniciarCobro(s: SolicitudCobro): Promise<ResultadoCobro> {
    if (this.fallar) throw new Error('pagos caído');
    this.solicitudes.push(s);
    return { cobroId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', estado: 'pendiente' };
  }
}

export function crearEntorno() {
  const validador = new ValidadorEventos();
  const almacen = new AlmacenPedidosMemoria(validador);
  const carritos = new CarritoMemoria();
  const catalogo = new CatalogoFalso();
  const cobros = new CobrosFalso();
  const saga = new SagaCompra(almacen, new MaquinaEstados());
  const checkout = new Checkout({
    catalogo,
    cotizador: new CotizadorFalso(),
    cobros,
    carritos,
    pedidos: almacen,
    uow: almacen,
    distritoOrigen: 'Lima',
  });
  const carrito = new CasosUsoCarrito(carritos, catalogo);
  return { validador, almacen, carritos, catalogo, cobros, saga, checkout, carrito };
}

export const SOLICITUD = {
  compradorId: COMPRADOR,
  idempotencyKey: 'clave-1',
  direccionEntrega: { distrito: 'Miraflores', direccion: 'Av. Larco 123' },
  contacto: { correo: 'comprador@example.com', telefono: '+51999999999' },
  items: [
    { productoId: PROD_1, cantidad: 2, precio: '59.90' },
    { productoId: PROD_3, cantidad: 1 },
  ],
};
