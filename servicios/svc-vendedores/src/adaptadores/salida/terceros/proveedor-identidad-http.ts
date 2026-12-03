import type { TipoDocumento } from '../../../dominio/modelo';
import {
  ProveedorNoDisponibleError,
  type ProveedorIdentidad,
  type ResultadoVerificacion,
} from '../../../dominio/puertos';

// Adaptador HTTP de ProveedorIdentidad (ESC-VEN-10, ADR-TAC-VEN-10). Traduce el contrato del
// proveedor externo (RENIEC/SUNAT o un agregador) a ResultadoVerificacion. Contrato esperado:
//   POST {url}/verificaciones  {tipoDocumento, numeroDocumento, nombre}
//   200 {coincide: boolean, motivo?: string}
// Caída, timeout o 5xx -> ProveedorNoDisponibleError (la verificación se reintenta, ESC-VEN-01).
// 4xx (el proveedor rechaza los datos) -> no coincide: el registro va a revisión manual.
export class ProveedorIdentidadHttp implements ProveedorIdentidad {
  constructor(
    private readonly url: string,
    private readonly timeoutMs = 3000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    if (!url) throw new Error('PROVEEDOR_IDENTIDAD_URL es obligatorio con el adaptador http');
  }

  async verificar(
    tipo: TipoDocumento,
    numero: string,
    nombre: string,
  ): Promise<ResultadoVerificacion> {
    let respuesta: Response;
    try {
      respuesta = await this.fetchFn(`${this.url.replace(/\/$/, '')}/verificaciones`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tipoDocumento: tipo, numeroDocumento: numero, nombre }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new ProveedorNoDisponibleError(`Proveedor de ${tipo} no responde: ${String(err)}`);
    }
    if (respuesta.status >= 500) {
      throw new ProveedorNoDisponibleError(`Proveedor de ${tipo} respondió ${respuesta.status}`);
    }
    if (!respuesta.ok) {
      return { coincide: false, motivo: `El proveedor rechazó los datos (${respuesta.status})` };
    }
    const cuerpo = (await respuesta.json()) as { coincide?: unknown; motivo?: unknown };
    if (typeof cuerpo.coincide !== 'boolean') {
      throw new ProveedorNoDisponibleError('Respuesta del proveedor fuera de contrato');
    }
    return cuerpo.coincide
      ? { coincide: true }
      : {
          coincide: false,
          motivo: typeof cuerpo.motivo === 'string' ? cuerpo.motivo : 'Datos inconsistentes',
        };
  }
}
