import { ConflictoError } from './errores';

// Máquina de estados del pedido y sus subpedidos (ADR-PED-04, ESC-PED-10). Las transiciones
// permitidas viven en la tabla `transicion_estado`; esta lista es la misma semilla de la migración
// y se usa con los adaptadores en memoria.
// ESC-PED-10 (Mantenibilidad) · ADR-TAC-PED-10 (táctica Parametrización).
export type EstadoPedido =
  | 'pendiente_pago'
  | 'pagado'
  | 'en_preparacion'
  | 'enviado'
  | 'entregado'
  | 'en_disputa'
  | 'cancelado'
  | 'reembolsado';

export type Entidad = 'pedido' | 'subpedido';

export interface Transicion {
  entidad: Entidad;
  origen: EstadoPedido;
  destino: EstadoPedido;
  evento: string;
}

export const TRANSICIONES_POR_DEFECTO: Transicion[] = [
  { entidad: 'pedido', origen: 'pendiente_pago', destino: 'pagado', evento: 'PagoConfirmado' },
  { entidad: 'pedido', origen: 'pendiente_pago', destino: 'cancelado', evento: 'PagoRechazado' },
  { entidad: 'pedido', origen: 'pendiente_pago', destino: 'cancelado', evento: 'Cancelacion' },
  { entidad: 'pedido', origen: 'pagado', destino: 'cancelado', evento: 'Cancelacion' },
  { entidad: 'pedido', origen: 'pagado', destino: 'entregado', evento: 'EntregaConfirmada' },
  { entidad: 'pedido', origen: 'cancelado', destino: 'reembolsado', evento: 'ReembolsoEmitido' },
  { entidad: 'pedido', origen: 'entregado', destino: 'reembolsado', evento: 'ReembolsoEmitido' },
  {
    entidad: 'subpedido',
    origen: 'pendiente_pago',
    destino: 'en_preparacion',
    evento: 'PagoConfirmado',
  },
  {
    entidad: 'subpedido',
    origen: 'pendiente_pago',
    destino: 'cancelado',
    evento: 'PagoRechazado',
  },
  { entidad: 'subpedido', origen: 'pendiente_pago', destino: 'cancelado', evento: 'Cancelacion' },
  { entidad: 'subpedido', origen: 'en_preparacion', destino: 'cancelado', evento: 'Cancelacion' },
  { entidad: 'subpedido', origen: 'en_preparacion', destino: 'enviado', evento: 'ListoDespacho' },
  {
    entidad: 'subpedido',
    origen: 'en_preparacion',
    destino: 'entregado',
    evento: 'EntregaConfirmada',
  },
  { entidad: 'subpedido', origen: 'enviado', destino: 'entregado', evento: 'EntregaConfirmada' },
  {
    entidad: 'subpedido',
    origen: 'cancelado',
    destino: 'reembolsado',
    evento: 'ReembolsoEmitido',
  },
  {
    entidad: 'subpedido',
    origen: 'entregado',
    destino: 'reembolsado',
    evento: 'ReembolsoEmitido',
  },
  // Disputas (migraciones/002_disputas.sql)
  { entidad: 'subpedido', origen: 'entregado', destino: 'en_disputa', evento: 'DisputaAbierta' },
  { entidad: 'subpedido', origen: 'en_disputa', destino: 'entregado', evento: 'DisputaResuelta' },
  {
    entidad: 'subpedido',
    origen: 'en_disputa',
    destino: 'reembolsado',
    evento: 'ReembolsoEmitido',
  },
];

export class MaquinaEstados {
  constructor(private readonly transiciones: Transicion[] = TRANSICIONES_POR_DEFECTO) {}

  permite(entidad: Entidad, origen: EstadoPedido, destino: EstadoPedido): boolean {
    return this.transiciones.some(
      (t) => t.entidad === entidad && t.origen === origen && t.destino === destino,
    );
  }

  validar(entidad: Entidad, origen: EstadoPedido, destino: EstadoPedido): void {
    if (!this.permite(entidad, origen, destino)) {
      throw new ConflictoError(`Transición no permitida para ${entidad}: ${origen} → ${destino}`);
    }
  }
}
