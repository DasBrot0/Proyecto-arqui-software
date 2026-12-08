// Entidades del módulo de Pagos y Liquidaciones. Montos en céntimos enteros.

export type EstadoCobro = 'pendiente' | 'confirmado' | 'rechazado' | 'cancelado';

export interface ItemCobro {
  productoId: string;
  cantidad: number;
}

export interface Cobro {
  id: string;
  pedidoId: string;
  compradorId: string | null;
  idempotencyKey: string;
  huella: string; // hash del contenido: misma clave con otro contenido -> 409
  montoCentimos: number;
  estado: EstadoCobro;
  referenciaPasarela: string | null;
  urlPago: string | null;
  motivoRechazo: string | null;
  creadoEn: Date;
  actualizadoEn: Date;
  confirmadoEn: Date | null;
  // Sigue pendiente pasado el tiempo máximo de verificación (5 min): alerta y revisión manual;
  // la verificación automática ya no lo consulta y lo cierra la conciliación (ADR-TAC-PAG-01).
  revisionManualDesde: Date | null;
  cargosEnviados: number;
  consultasEstado: number;
  sinRespuestaEn: Date | null;
}

export type MotivoRechazoWebhook = 'firma_invalida' | 'fuera_de_ventana';

export interface WebhookRechazado {
  id?: number;
  motivo: MotivoRechazoWebhook;
  origen: string | null;
  referenciaDeclarada: string | null;
  recibidoEn: Date;
}

// Retención del monto de cada subpedido (custodia del pago protegido, RF-PAG-04)
export type EstadoRetencion =
  | 'PENDIENTE_PAGO' // creada con el cobro, aún sin confirmar
  | 'RETENIDA' // pago confirmado; el dinero está en custodia
  | 'EN_DISPUTA' // DisputaAbierta suspendió la liberación
  | 'EN_COMPENSACION' // se registró un reembolso total pendiente de ejecutar
  | 'LIBERADA' // pasó al saldo del vendedor
  | 'REEMBOLSADA'
  | 'CANCELADA'; // el pedido se canceló antes de pagar

export interface Retencion {
  id: string;
  cobroId: string;
  pedidoId: string;
  subpedidoId: string;
  vendedorId: string;
  montoCentimos: number;
  montoReembolsadoCentimos: number;
  tasaComision: number; // tasa vigente al crear el pedido (ESC-PAG-12)
  comisionCentimos: number;
  items: ItemCobro[];
  estado: EstadoRetencion;
  entregadoEn: Date | null;
  reclamoHasta: Date | null;
  disputaId: string | null;
  liberadaEn: Date | null;
  liquidacionId: string | null;
  actualizadoEn: Date;
}

export type MotivoCompensacion =
  'pedido_cancelado' | 'disputa_a_favor_comprador' | 'disputa_parcial';
export type EstadoCompensacion = 'PENDIENTE' | 'EJECUTADA' | 'FALLIDA';

// Paso de la transacción compensatoria (Compensating Transaction)
export interface Compensacion {
  id: string;
  retencionId: string;
  cobroId: string;
  pedidoId: string;
  subpedidoId: string;
  vendedorId: string;
  motivo: MotivoCompensacion;
  montoCentimos: number;
  total: boolean; // reembolsa todo lo que quedaba retenido
  ajusteLiquidacion: boolean; // el dinero ya había pasado al saldo del vendedor
  idempotencyKey: string; // reembolso:<subpedidoId>
  estado: EstadoCompensacion;
  intentos: number;
  ultimoError: string | null;
  reembolsoPasarelaId: string | null;
  correlationId: string;
  creadoEn: Date;
  ejecutadaEn: Date | null;
}

export interface Movimiento {
  cuenta: string;
  montoCentimos: number;
}

export type TipoAsiento =
  'COBRO_CONFIRMADO' | 'LIBERACION' | 'REEMBOLSO' | 'AJUSTE_REEMBOLSO' | 'LIQUIDACION';

export interface Asiento {
  id: string;
  tipo: TipoAsiento;
  referencia: string;
  movimientos: Movimiento[];
  creadoEn: Date;
}

export interface DetalleLiquidacion {
  vendedorId: string;
  montoCentimos: number;
}

export interface Liquidacion {
  id: string;
  creadoEn: Date;
  estado: 'ABIERTA' | 'CERRADA';
  totalCentimos: number;
  vendedores: number;
  detalles: DetalleLiquidacion[];
}

export type EstadoComprobante = 'PENDIENTE' | 'EMITIDO' | 'FALLIDO';

export interface Comprobante {
  id: string;
  retencionId: string;
  vendedorId: string;
  montoComisionCentimos: number;
  estado: EstadoComprobante;
  intentos: number;
  numero: string | null;
  ultimoError: string | null;
  creadoEn: Date;
}

export type TipoDiferencia = 'FALTA_EN_QHATU' | 'FALTA_EN_PASARELA' | 'MONTO_DISTINTO';

export interface Diferencia {
  tipo: TipoDiferencia;
  referencia: string;
  cobroId: string | null;
  montoQhatuCentimos: number | null;
  montoPasarelaCentimos: number | null;
}

export interface Conciliacion {
  id: string;
  fecha: string; // AAAA-MM-DD
  cobrosRevisados: number;
  diferencias: Diferencia[];
  creadoEn: Date;
}
