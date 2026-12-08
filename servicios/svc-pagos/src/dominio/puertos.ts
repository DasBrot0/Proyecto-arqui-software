import type { Outbox, RegistroEventosProcesados } from './eventos';
import type {
  Asiento,
  Cobro,
  Compensacion,
  Comprobante,
  Conciliacion,
  DetalleLiquidacion,
  EstadoCompensacion,
  Liquidacion,
  MotivoRechazoWebhook,
  Retencion,
  WebhookRechazado,
} from './modelo';

// Puertos de salida del dominio de Pagos. Los implementan los adaptadores (PostgreSQL, memoria,
// pasarela simulada o Mercado Pago, proveedor de facturación). El dominio no conoce a ninguno.

export interface RepositorioCobros {
  buscarPorClave(idempotencyKey: string): Promise<Cobro | null>;
  buscarPorId(id: string): Promise<Cobro | null>;
  buscarPorReferencia(referencia: string): Promise<Cobro | null>;
  crear(cobro: Cobro): Promise<void>;
  actualizar(cobro: Cobro): Promise<void>;
  pendientes(creadosAntesDe: Date, limite: number): Promise<Cobro[]>;
  confirmadosEntre(desde: Date, hasta: Date): Promise<Cobro[]>;
  buscarPorPedido(pedidoId: string): Promise<Cobro | null>;
  recientes(limite: number): Promise<Cobro[]>;
  sumarCargoEnviado(cobroId: string): Promise<void>;
  sumarConsultaEstado(cobroId: string): Promise<void>;
  marcarSinRespuesta(cobroId: string, ahora: Date): Promise<void>;
}

export interface RepositorioWebhooksRechazados {
  registrar(rechazo: WebhookRechazado): Promise<void>;
  recientes(limite: number): Promise<WebhookRechazado[]>;
  totalesPorMotivo(): Promise<Record<MotivoRechazoWebhook, number>>;
}

export interface RepositorioRetenciones {
  crear(retencion: Retencion): Promise<void>;
  porId(id: string): Promise<Retencion | null>;
  porSubpedido(subpedidoId: string): Promise<Retencion | null>;
  porPedido(pedidoId: string): Promise<Retencion[]>;
  porCobro(cobroId: string): Promise<Retencion[]>;
  actualizar(retencion: Retencion): Promise<void>;
  liberables(ahora: Date, limite: number): Promise<Retencion[]>;
  marcarLiquidadas(vendedorId: string, liquidacionId: string): Promise<void>;
}

export interface SaldoVendedor {
  vendedorId: string;
  saldoCentimos: number;
}

// Libro mayor de doble entrada (ADR-PAG-03): asientos inmutables cuyos movimientos suman cero.
export interface LibroMayor {
  registrar(asiento: Asiento): Promise<void>;
  saldo(cuenta: string): Promise<number>;
  // Vendedores con saldo distinto de cero, ordenados por id (paginación por clave)
  vendedoresConSaldo(limite: number, despuesDe: string | null): Promise<SaldoVendedor[]>;
}

export interface RepositorioCompensaciones {
  // false si ya existía una compensación con la misma clave idempotente
  registrar(compensacion: Compensacion): Promise<boolean>;
  porId(id: string): Promise<Compensacion | null>;
  ejecutables(maxIntentos: number, limite: number): Promise<Compensacion[]>;
  listar(estado?: EstadoCompensacion): Promise<Compensacion[]>;
  actualizar(compensacion: Compensacion): Promise<void>;
  // Transición condicional a EJECUTADA; false si otra tarea ya la ejecutó
  marcarEjecutada(id: string, reembolsoPasarelaId: string, ahora: Date): Promise<boolean>;
}

export interface RepositorioLiquidaciones {
  crear(liquidacion: Liquidacion): Promise<void>;
  agregarDetalles(liquidacionId: string, detalles: DetalleLiquidacion[]): Promise<void>;
  cerrar(liquidacionId: string, totalCentimos: number, vendedores: number): Promise<void>;
}

export interface RepositorioComprobantes {
  crear(comprobante: Comprobante): Promise<void>;
  pendientes(maxIntentos: number, limite: number): Promise<Comprobante[]>;
  actualizar(comprobante: Comprobante): Promise<void>;
}

export interface RepositorioConciliaciones {
  guardar(conciliacion: Conciliacion): Promise<void>;
}

export interface RepositorioComisiones {
  tasaVigente(categoria: string, fecha: Date): Promise<number | null>;
}

export interface Transaccion {
  cobros: RepositorioCobros;
  retenciones: RepositorioRetenciones;
  libro: LibroMayor;
  compensaciones: RepositorioCompensaciones;
  liquidaciones: RepositorioLiquidaciones;
  comprobantes: RepositorioComprobantes;
  conciliaciones: RepositorioConciliaciones;
  comisiones: RepositorioComisiones;
  webhooksRechazados: RepositorioWebhooksRechazados;
  outbox: Outbox;
  eventos: RegistroEventosProcesados;
}

// Unidad de trabajo: todo lo que hace fn se guarda junto o no se guarda.
export interface UnidadDeTrabajo {
  ejecutar<T>(fn: (tx: Transaccion) => Promise<T>): Promise<T>;
}

export type EstadoPasarela = 'aprobado' | 'rechazado' | 'pendiente';

export interface ResultadoReporte {
  referencia: string;
  montoCentimos: number;
  estado: EstadoPasarela;
}

// Lo que el dominio sabe de un cobro para consultarlo: la referencia si la pasarela llegó a
// responder, y siempre el pedido y la clave idempotente con que se envió el cargo.
export interface ConsultaCobro {
  referencia: string | null;
  pedidoId: string;
  idempotencyKey: string;
}

// `inexistente`: la pasarela no tiene ningún cargo con esa referencia o clave (no hubo cargo).
export interface EstadoConsultado {
  estado: EstadoPasarela | 'inexistente';
  referencia?: string;
  montoCentimos?: number;
  motivo?: string;
}

// Notificación (webhook) tal como llegó por HTTP: cabeceras en minúsculas y cuerpo crudo.
export interface NotificacionWebhook {
  cabeceras: Record<string, string | undefined>;
  cuerpo: Buffer;
  ahora: Date;
  origen?: string;
}

export type MotivoWebhookInvalido = 'firma_invalida' | 'fuera_de_ventana' | 'formato';

export type ResultadoWebhook =
  | { valida: true; referencia: string }
  | { valida: false; motivo: MotivoWebhookInvalido; referencia?: string };

// Capa anticorrupción hacia la pasarela (ADR-PAG-01, ADR-TAC-PAG-11): cobrar, consultar,
// reembolsar, verificar webhook y descargar el reporte. El vocabulario del proveedor (formato del
// webhook, esquema de firma, estados) no pasa del adaptador. Los datos de tarjeta nunca llegan al
// backend.
export interface PasarelaPagos {
  readonly nombre: string;
  crearCobro(solicitud: {
    cobroId: string;
    pedidoId: string;
    montoCentimos: number;
    idempotencyKey: string;
  }): Promise<{ referencia: string; urlPago?: string }>;
  // Solo lectura (GET): se puede repetir sin riesgo. Nunca crea un cargo (ADR-TAC-PAG-01).
  consultarEstado(consulta: ConsultaCobro): Promise<EstadoConsultado>;
  reembolsar(solicitud: {
    idempotencyKey: string;
    referencia: string;
    montoCentimos: number;
  }): Promise<{ reembolsoId: string }>;
  verificarWebhook(notificacion: NotificacionWebhook): Promise<ResultadoWebhook>;
  obtenerReporte(desde: Date, hasta: Date): Promise<ResultadoReporte[]>;
}

// Proveedor de facturación electrónica OSE/PSE (ADR-PAG-06)
export interface ProveedorFacturacion {
  emitir(solicitud: {
    comprobanteId: string;
    vendedorId: string;
    montoCentimos: number;
    concepto: string;
  }): Promise<{ numero: string }>;
}

// Avisos de los casos de uso de cobro para la observabilidad (logs y métricas). Lo implementa la
// raíz de composición; el dominio no conoce el log ni Prometheus.
export interface ObservadorCobros {
  sinRespuesta(cobro: Cobro, error: string): void;
  resueltoPorConsulta(cobro: Cobro, estado: Cobro['estado']): void;
  revisionManual(cobro: Cobro): void;
}
