// Modelo común de Logística (ADR-LOG-03): el vocabulario de cada courier se traduce a estos estados.

export const ESTADOS = [
  'CREADO',
  'GUIA_GENERADA',
  'RECOGIDO',
  'EN_TRANSITO',
  'EN_REPARTO',
  'ENTREGADO',
  'FALLIDO',
  'DEVUELTO',
  'ANULADO',
] as const;
export type EstadoComun = (typeof ESTADOS)[number];

// Transiciones permitidas (también sembradas en la tabla transicion_permitida): un estado que llega
// tarde, p. ej. EN_TRANSITO después de ENTREGADO, no hace retroceder el envío.
export const TRANSICIONES: Record<EstadoComun, EstadoComun[]> = {
  CREADO: ['GUIA_GENERADA', 'ANULADO'],
  GUIA_GENERADA: ['RECOGIDO', 'EN_TRANSITO', 'ANULADO'],
  RECOGIDO: ['EN_TRANSITO', 'EN_REPARTO', 'FALLIDO'],
  EN_TRANSITO: ['EN_REPARTO', 'ENTREGADO', 'FALLIDO'],
  EN_REPARTO: ['ENTREGADO', 'FALLIDO'],
  FALLIDO: ['EN_REPARTO', 'DEVUELTO'],
  ENTREGADO: [],
  DEVUELTO: [],
  ANULADO: [],
};

export function esTransicionPermitida(origen: EstadoComun, destino: EstadoComun): boolean {
  return TRANSICIONES[origen].includes(destino);
}

// Strangler Fig: cada courier se integra por ARCHIVO (importador diario) o por API (webhooks).
// Cambiar la marca migra al courier sin que los consumidores de EntregaConfirmada lo noten.
export type ModoIntegracion = 'ARCHIVO' | 'API';

export interface Courier {
  id: string;
  nombre: string;
  modoIntegracion: ModoIntegracion;
  activo: boolean;
}

export interface Tarifa {
  courierId: string;
  distritoOrigen: string;
  distritoDestino: string;
  tarifaBase: number; // céntimos, hasta 1 kg
  tarifaKgAdicional: number; // céntimos
  plazoDias: number;
}

export interface Evidencia {
  tipo: 'foto' | 'firma' | 'codigo';
  ref: string;
}

export interface Envio {
  id: string;
  subpedidoId: string;
  pedidoId: string;
  vendedorId: string;
  compradorId: string | null;
  courierId: string | null;
  guia: string | null;
  estado: EstadoComun;
  distritoDestino: string;
  direccionCifrada: string; // cifrada por campo (ADR-TAC-LOG-06)
  unidades: number;
  estadoActualizadoEn: Date;
  entregadoEn: Date | null;
}

export interface EstadoEnvio {
  envioId: string;
  estado: EstadoComun;
  estadoOriginal: string | null;
  fechaCourier: Date;
  recibidoEn: Date;
}

// Normaliza el nombre del distrito para comparar sin tildes ni mayúsculas
export function normalizarDistrito(distrito: string): string {
  return distrito.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// Se estima 1 kg por unidad: tarifa base hasta 1 kg más el adicional por cada kg extra
export function calcularCosto(
  tarifa: Pick<Tarifa, 'tarifaBase' | 'tarifaKgAdicional'>,
  unidades: number,
) {
  return tarifa.tarifaBase + Math.max(unidades - 1, 0) * tarifa.tarifaKgAdicional;
}

export function aSoles(centimos: number): string {
  return (centimos / 100).toFixed(2);
}
