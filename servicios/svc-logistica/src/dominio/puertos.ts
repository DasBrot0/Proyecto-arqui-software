import type { Outbox, RegistroEventosProcesados } from './eventos';
import type {
  Courier as DatosCourier,
  EstadoComun,
  Envio,
  EstadoEnvio,
  ModoIntegracion,
  Tarifa,
} from './modelo';

// Puerto `Courier` (ADR-LOG-05): una sola interfaz para todos los couriers. La implementa una
// fachada que enruta a un adaptador por courier según su modo de integración (Strangler Fig).
export interface Courier {
  generarGuia(courier: DatosCourier, envio: Envio): Promise<string>;
  anularGuia(courier: DatosCourier, guia: string): Promise<void>;
}

export interface CifradorCampos {
  cifrar(texto: string): string;
  descifrar(cifrado: string): string;
}

export interface ArchivoCourier {
  courierId: string;
  nombre: string;
  contenido: string;
}

// Origen de los archivos diarios de couriers sin API (SFTP en producción)
export interface FuenteArchivos {
  descargar(courierId: string): Promise<ArchivoCourier[]>;
  marcarProcesado(archivo: ArchivoCourier): Promise<void>;
}

export interface OpcionTarifa {
  courier: DatosCourier;
  tarifa: Tarifa;
}

export interface RepositorioEnvios {
  obtenerPorSubpedido(subpedidoId: string): Promise<Envio | null>;
  obtenerPorGuia(courierId: string, guia: string): Promise<Envio | null>;
  listarPorPedido(pedidoId: string): Promise<Envio[]>;
  pendientesDeGuia(limite: number): Promise<Envio[]>;
  guardar(envio: Envio): Promise<void>;
  agregarHistorial(estado: EstadoEnvio): Promise<void>;
  historial(envioId: string): Promise<EstadoEnvio[]>;
}

export interface RepositorioCouriers {
  obtener(id: string): Promise<DatosCourier | null>;
  listar(): Promise<DatosCourier[]>;
  cambiarModo(id: string, modo: ModoIntegracion): Promise<void>;
  equivalencias(courierId: string): Promise<Map<string, EstadoComun>>;
  transicionPermitida(origen: EstadoComun, destino: EstadoComun): Promise<boolean>;
  // Tarifas de couriers activos con cobertura en ambos distritos, de menor a mayor costo
  tarifas(distritoOrigen: string, distritoDestino: string): Promise<OpcionTarifa[]>;
  // Para asignar un subpedido: couriers activos con cobertura en el destino, de menor a mayor costo
  candidatos(distritoDestino: string): Promise<OpcionTarifa[]>;
  tarifaRespaldo(distritoDestino: string): Promise<{ costo: number; plazoDias: number } | null>;
}

export interface TxLogistica {
  envios: RepositorioEnvios;
  couriers: RepositorioCouriers;
  outbox: Outbox;
  eventos: RegistroEventosProcesados;
}

export interface UnidadDeTrabajo {
  ejecutar<T>(fn: (tx: TxLogistica) => Promise<T>): Promise<T>;
}
