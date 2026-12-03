import CircuitBreaker from 'opossum';
import { Gauge } from 'prom-client';
import {
  BusquedaDegradadaError,
  type ConsultaBusqueda,
  type DocumentoProducto,
  type ResultadoBusqueda,
} from '../../../dominio/busqueda';
import type { IndiceProductos } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';
import { registro } from '../../../observabilidad/metricas';

// ESC-CAT-01 (disponibilidad), iteración 4 del ADD, DEC-35.
// Interruptor de circuito (ADR-TAC-CAT-01): timeout de 800 ms por consulta y, si falla el 50% o más
// de las solicitudes en una ventana de 10 s con al menos 20 solicitudes, pasa a modo degradado y
// responde 503 hasta que el índice se recupere (prueba una solicitud cada 30 s).
export const TIMEOUT_CONSULTA_MS = 800;
export const VENTANA_MS = 10_000;
export const VOLUMEN_MINIMO = 20;
export const ESPERA_REINTENTO_MS = 30_000;

const modoDegradado = new Gauge({
  name: 'busqueda_modo_degradado',
  help: '1 si el interruptor hacia OpenSearch está abierto (BusquedaModoDegradado)',
  registers: [registro],
});

export class IndiceConInterruptor implements IndiceProductos {
  private readonly consultas: CircuitBreaker<[ConsultaBusqueda], ResultadoBusqueda>;
  private readonly sugerencias: CircuitBreaker<[string, number], string[]>;
  private readonly vecinos: CircuitBreaker<[string, number], DocumentoProducto[] | null>;

  constructor(
    private readonly indice: IndiceProductos,
    opciones: { timeoutMs?: number; esperaReintentoMs?: number; volumenMinimo?: number } = {},
  ) {
    const config = {
      timeout: opciones.timeoutMs ?? TIMEOUT_CONSULTA_MS,
      errorThresholdPercentage: 50,
      resetTimeout: opciones.esperaReintentoMs ?? ESPERA_REINTENTO_MS,
      volumeThreshold: opciones.volumenMinimo ?? VOLUMEN_MINIMO,
      rollingCountTimeout: VENTANA_MS,
    };
    this.consultas = new CircuitBreaker((c: ConsultaBusqueda) => indice.buscar(c), config);
    // Sugerencias: tiempo de espera de 150 ms (ADR-TAC-CAT-11)
    this.sugerencias = new CircuitBreaker((p: string, l: number) => indice.sugerir(p, l), {
      ...config,
      timeout: 150,
    });
    // Similares de la ficha (ESC-CAT-15): mismo interruptor que la búsqueda, 800 ms
    this.vecinos = new CircuitBreaker((id: string, l: number) => indice.similares(id, l), config);
    this.consultas.on('open', () => {
      modoDegradado.set(1);
      log('warn', 'BusquedaModoDegradado: interruptor abierto hacia OpenSearch');
    });
    this.consultas.on('close', () => {
      modoDegradado.set(0);
      log('info', 'Búsqueda recuperada: interruptor cerrado');
    });
  }

  get abierto(): boolean {
    return this.consultas.opened;
  }

  async buscar(consulta: ConsultaBusqueda): Promise<ResultadoBusqueda> {
    try {
      return await this.consultas.fire(consulta);
    } catch (err) {
      throw new BusquedaDegradadaError(`Búsqueda no disponible: ${(err as Error).message}`);
    }
  }

  // Si las sugerencias fallan, la caja de búsqueda sigue funcionando sin autocompletar
  async sugerir(prefijo: string, limite: number): Promise<string[]> {
    try {
      return await this.sugerencias.fire(prefijo, limite);
    } catch {
      return [];
    }
  }

  async similares(productoId: string, limite: number): Promise<DocumentoProducto[] | null> {
    try {
      return await this.vecinos.fire(productoId, limite);
    } catch (err) {
      throw new BusquedaDegradadaError(`Similares no disponibles: ${(err as Error).message}`);
    }
  }

  // La escritura no pasa por el interruptor: si falla, el consumidor reintenta y luego va a la DLQ
  indexar(documento: DocumentoProducto): Promise<boolean> {
    return this.indice.indexar(documento);
  }

  eliminar(productoId: string, version: number): Promise<boolean> {
    return this.indice.eliminar(productoId, version);
  }

  reconstruir(documentos: AsyncIterable<DocumentoProducto[]>): Promise<number> {
    return this.indice.reconstruir(documentos);
  }
}
