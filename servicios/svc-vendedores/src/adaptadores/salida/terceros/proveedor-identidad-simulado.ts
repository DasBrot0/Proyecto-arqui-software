import type { TipoDocumento } from '../../../dominio/modelo';
import {
  ProveedorNoDisponibleError,
  type ProveedorIdentidad,
  type ResultadoVerificacion,
} from '../../../dominio/puertos';

// Adaptador simulado de ProveedorIdentidad (RENIEC/SUNAT). Un adaptador real implementaría la
// misma interfaz con llamadas HTTPS al proveedor (PROVEEDOR_IDENTIDAD_URL).
// Reglas de la simulación: un documento que termina en 9 no coincide con la fuente oficial
// (queda OBSERVADO); porcentajeFallas simula caídas del proveedor (se reintenta con espera).
export class ProveedorIdentidadSimulado implements ProveedorIdentidad {
  constructor(
    private readonly porcentajeFallas = 0,
    private readonly azar: () => number = Math.random,
  ) {}

  async verificar(
    tipo: TipoDocumento,
    numero: string,
    _nombre: string,
  ): Promise<ResultadoVerificacion> {
    if (this.azar() * 100 < this.porcentajeFallas) {
      throw new ProveedorNoDisponibleError(`Proveedor de ${tipo} no disponible (simulado)`);
    }
    if (numero.endsWith('9')) {
      return {
        coincide: false,
        motivo: `El titular del ${tipo} no coincide con la fuente oficial`,
      };
    }
    return { coincide: true };
  }
}
