import type { Outbox, RegistroEventosProcesados } from './eventos';
import type {
  Disputa,
  EstadoDisputa,
  MensajeDisputa,
  Resena,
  Reputacion,
  SubpedidoEntregado,
  TipoDocumento,
  Vendedor,
} from './modelo';

// Puertos (interfaces) que implementan los adaptadores de salida. El dominio no los conoce.

export interface ResultadoVerificacion {
  coincide: boolean;
  motivo?: string;
}

export class ProveedorNoDisponibleError extends Error {}

// Interfaz propia hacia RENIEC/SUNAT con un adaptador por proveedor (ESC-VEN-10, ADR-TAC-VEN-10)
export interface ProveedorIdentidad {
  verificar(tipo: TipoDocumento, numero: string, nombre: string): Promise<ResultadoVerificacion>;
}

// Cifrado por campo del DNI/RUC con índice ciego (ADR-TAC-VEN-11)
export interface CifradorDocumentos {
  cifrar(texto: string): string;
  descifrar(cifrado: string): string;
  indiceCiego(texto: string): string;
}

export interface RepositorioVendedores {
  obtener(id: string): Promise<Vendedor | null>;
  obtenerPorIndice(indice: string): Promise<Vendedor | null>;
  guardar(vendedor: Vendedor): Promise<void>;
  pendientesDeVerificacion(ahora: Date, limite: number): Promise<Vendedor[]>;
  listarPorEstado(estado: Vendedor['estado']): Promise<Vendedor[]>;
}

export interface RepositorioEntregas {
  obtener(subpedidoId: string): Promise<SubpedidoEntregado | null>;
  guardar(entrega: SubpedidoEntregado): Promise<void>;
}

export interface RepositorioResenas {
  existeParaSubpedido(subpedidoId: string): Promise<boolean>;
  guardar(resena: Resena): Promise<void>;
  listarPorVendedor(vendedorId: string, limite: number): Promise<Resena[]>;
}

export interface RepositorioReputacion {
  obtener(vendedorId: string): Promise<Reputacion | null>;
  sumar(vendedorId: string, calificacion: number): Promise<Reputacion>;
}

export interface RepositorioDisputas {
  obtener(id: string): Promise<Disputa | null>;
  abiertaParaSubpedido(subpedidoId: string): Promise<Disputa | null>;
  guardar(disputa: Disputa): Promise<void>;
  listarPorEstado(estado: EstadoDisputa): Promise<Disputa[]>;
  agregarMensaje(mensaje: MensajeDisputa): Promise<void>;
  mensajes(disputaId: string): Promise<MensajeDisputa[]>;
}

// Todo lo que se usa dentro de una misma transacción (cambio + outbox + evento procesado)
export interface TxVendedores {
  vendedores: RepositorioVendedores;
  entregas: RepositorioEntregas;
  resenas: RepositorioResenas;
  reputacion: RepositorioReputacion;
  disputas: RepositorioDisputas;
  outbox: Outbox;
  eventos: RegistroEventosProcesados;
}

// Caché del perfil público y la reputación (ADR-TAC-VEN-03, cache-aside en Redis con clave
// `vendedor:perfil:{vendedorId}`). La implementación nunca lanza: si Redis falla se lee la base.
export interface CachePerfiles {
  obtener<T>(clave: string): Promise<T | null>;
  guardar(clave: string, valor: unknown, ttlSegundos: number): Promise<void>;
  invalidar(...claves: string[]): Promise<void>;
}

export const sinCache: CachePerfiles = {
  obtener: async () => null,
  guardar: async () => undefined,
  invalidar: async () => undefined,
};

export interface UnidadDeTrabajo {
  ejecutar<T>(fn: (tx: TxVendedores) => Promise<T>): Promise<T>;
}
