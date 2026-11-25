// Entidades del módulo Vendedores, Reputación y Disputas (ADR-VEN-04).

export type TipoDocumento = 'DNI' | 'RUC';
export type EstadoVendedor = 'PENDIENTE' | 'VERIFICADO' | 'OBSERVADO' | 'RECHAZADO' | 'SUSPENDIDO';

export interface Vendedor {
  id: string;
  nombre: string;
  tipoDocumento: TipoDocumento;
  documentoCifrado: string; // AES-256-GCM, nunca en claro (ADR-TAC-VEN-11)
  documentoIndice: string; // índice ciego (HMAC) para detectar duplicados sin descifrar
  categoria: string;
  estado: EstadoVendedor;
  motivo: string | null;
  intentosVerificacion: number;
  proximoIntentoEn: Date | null;
  creadoEn: Date;
  actualizadoEn: Date;
}

// Subpedido entregado (traducido de EntregaConfirmada): habilita la reseña y la disputa.
export interface SubpedidoEntregado {
  subpedidoId: string;
  pedidoId: string;
  vendedorId: string;
  compradorId: string | null;
  entregadoEn: Date;
}

export interface Resena {
  id: string;
  subpedidoId: string;
  vendedorId: string;
  compradorId: string;
  calificacion: number;
  comentario: string;
  creadaEn: Date;
}

// Agregado de reputación actualizado de forma incremental (ADR-VEN-05)
export interface Reputacion {
  vendedorId: string;
  cantidad: number;
  suma: number;
}

export type EstadoDisputa = 'ABIERTA' | 'RESUELTA';
export type Resolucion = 'a_favor_comprador' | 'a_favor_vendedor' | 'parcial';

export interface Disputa {
  id: string;
  subpedidoId: string;
  pedidoId: string;
  vendedorId: string;
  compradorId: string;
  motivo: string;
  evidencias: string[]; // referencias (claves en S3), no los archivos
  estado: EstadoDisputa;
  resolucion: Resolucion | null;
  montoReembolso: string | null;
  abiertaEn: Date;
  resueltaEn: Date | null;
  resueltaPor: string | null;
}

export interface MensajeDisputa {
  id: string;
  disputaId: string;
  autorId: string;
  texto: string;
  evidenciaRef: string | null;
  creadoEn: Date;
}

export function promedio(reputacion: Reputacion | null): number {
  if (!reputacion || reputacion.cantidad === 0) return 0;
  return Math.round((reputacion.suma / reputacion.cantidad) * 100) / 100;
}
