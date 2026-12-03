import type { ProveedorIdentidad } from '../../../dominio/puertos';
import { ProveedorIdentidadHttp } from './proveedor-identidad-http';
import { ProveedorIdentidadSimulado } from './proveedor-identidad-simulado';

// Elección del adaptador de ProveedorIdentidad por configuración (ESC-VEN-10, ADR-TAC-VEN-10).
// Cambiar de proveedor = escribir un adaptador en esta carpeta, registrarlo aquí y cambiar la
// variable PROVEEDOR_IDENTIDAD. El dominio (verificación) no cambia.
export interface ConfigProveedorIdentidad {
  tipo: string; // PROVEEDOR_IDENTIDAD: simulado | http
  url?: string; // PROVEEDOR_IDENTIDAD_URL (adaptador http)
  porcentajeFallas?: number; // PROVEEDOR_IDENTIDAD_FALLAS (adaptador simulado)
  timeoutMs?: number;
}

export function crearProveedorIdentidad(config: ConfigProveedorIdentidad): ProveedorIdentidad {
  switch (config.tipo) {
    case 'simulado':
      return new ProveedorIdentidadSimulado(config.porcentajeFallas ?? 0);
    case 'http':
      return new ProveedorIdentidadHttp(config.url ?? '', config.timeoutMs);
    default:
      throw new Error(`PROVEEDOR_IDENTIDAD desconocido: ${config.tipo} (use simulado o http)`);
  }
}
