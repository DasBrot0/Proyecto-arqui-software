import type { EstadoPedido } from './estados';

// Entidades del módulo. Un pedido se divide en un subpedido por vendedor (RF-PED-05).
export interface DireccionEntrega {
  distrito: string;
  direccion: string;
}

export interface Contacto {
  correo?: string;
  telefono?: string;
}

export interface Item {
  productoId: string;
  cantidad: number;
  precioUnitarioCentimos: number;
}

export interface Subpedido {
  id: string;
  pedidoId: string;
  vendedorId: string;
  estado: EstadoPedido;
  subtotalCentimos: number;
  envioCentimos: number;
  plazoDias: number;
  items: Item[];
}

export interface Pedido {
  id: string;
  compradorId: string;
  estado: EstadoPedido;
  idempotencyKey: string;
  direccionEntrega: DireccionEntrega;
  contacto: Contacto;
  subtotalCentimos: number;
  envioCentimos: number;
  totalCentimos: number;
  cobroId?: string;
  creadoEn: Date;
  subpedidos: Subpedido[];
}

export function subtotalDe(items: Item[]): number {
  return items.reduce((suma, i) => suma + i.cantidad * i.precioUnitarioCentimos, 0);
}

// Estados que impiden cancelar: el vendedor ya entregó el paquete al courier
export const ESTADOS_DESPACHADOS: EstadoPedido[] = [
  'enviado',
  'entregado',
  'en_disputa',
  'reembolsado',
];
