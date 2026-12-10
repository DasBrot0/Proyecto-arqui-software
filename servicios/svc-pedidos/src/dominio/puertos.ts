import type { Outbox, RegistroEventosProcesados } from './eventos';
import type { Entidad, EstadoPedido, Transicion } from './estados';
import type { Pedido, Subpedido } from './pedido';

// Puertos del dominio: el dominio define las interfaces y los adaptadores las implementan.

export interface ItemCarrito {
  productoId: string;
  cantidad: number;
}

export interface RepositorioCarrito {
  obtener(compradorId: string): Promise<ItemCarrito[]>;
  poner(compradorId: string, productoId: string, cantidad: number): Promise<void>;
  quitar(compradorId: string, productoId: string): Promise<void>;
  vaciar(compradorId: string): Promise<void>;
  deshacer(compradorId: string, productoId: string): Promise<boolean>;
}

// API de precio y stock de svc-catalogo (contratos/apis/precios-stock.v1.yaml)
export interface PrecioStock {
  productoId: string;
  vendedorId?: string;
  precio: string;
  stockDisponible: number;
  estado: 'disponible' | 'agotado' | 'no_disponible';
}

export interface CatalogoPreciosStock {
  consultar(productoIds: string[]): Promise<PrecioStock[]>;
}

// API de cotización de svc-logistica (contratos/apis/cotizaciones.v1.yaml)
export interface CotizadorEnvios {
  cotizar(
    distritoOrigen: string,
    distritoDestino: string,
    items: ItemCarrito[],
  ): Promise<{ costoCentimos: number; plazoDias: number; tarifaRespaldo?: boolean }>;
}

// API de cobros de svc-pagos (contratos/apis/cobros.v1.yaml)
export interface SolicitudCobro {
  pedidoId: string;
  compradorId: string;
  montoCentimos: number;
  subpedidos: {
    subpedidoId: string;
    vendedorId: string;
    montoCentimos: number;
    items: ItemCarrito[];
  }[];
}

export interface ResultadoCobro {
  cobroId: string;
  estado: 'pendiente' | 'confirmado' | 'rechazado';
  urlPago?: string;
}

export interface ServicioCobros {
  iniciarCobro(solicitud: SolicitudCobro): Promise<ResultadoCobro>;
}

export interface RepositorioPedidos {
  crear(pedido: Pedido): Promise<void>;
  obtener(id: string): Promise<Pedido | null>;
  obtenerPorClave(compradorId: string, idempotencyKey: string): Promise<Pedido | null>;
  listarPorComprador(compradorId: string): Promise<Pedido[]>;
  listarSubpedidosDeVendedor(vendedorId: string): Promise<Subpedido[]>;
  obtenerSubpedido(id: string): Promise<Subpedido | null>;
  asignarCobro(pedidoId: string, cobroId: string): Promise<void>;
  // Transición condicional: solo cambia si el estado actual es `origen`; registra el historial.
  cambiarEstado(
    entidad: Entidad,
    id: string,
    origen: EstadoPedido,
    destino: EstadoPedido,
    motivo: string,
  ): Promise<boolean>;
  transiciones(): Promise<Transicion[]>;
}

export interface TransaccionPedidos {
  pedidos: RepositorioPedidos;
  outbox: Outbox;
  eventos: RegistroEventosProcesados;
}

// Unidad de trabajo: el cambio, el outbox y el evento procesado se guardan juntos.
export interface UnidadDeTrabajo {
  ejecutar<T>(fn: (tx: TransaccionPedidos) => Promise<T>): Promise<T>;
}
