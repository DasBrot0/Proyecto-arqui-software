import CircuitBreaker from 'opossum';
import {
  ErrorProveedor,
  type Canal,
  type Mensaje,
  type ProveedorMensajeria,
  type ResultadoEnvio,
} from './dominio/mensaje';
import { circuitoAbierto, duracion, envios, reintentos } from './observabilidad/metricas';
import { log } from './observabilidad/log';
import {
  CacheIdempotencia,
  conReintentos,
  conTimeout,
  LimitadorTasa,
  type OpcionesReintento,
} from './resiliencia/politicas';

export class CircuitoAbiertoError extends Error {}

export interface PoliticaProveedor {
  timeoutMs: number;
  reintento: Omit<OpcionesReintento, 'alReintentar'>;
  interruptor: { umbralErrorPorcentaje: number; volumenMinimo: number; esperaReaperturaMs: number };
  tasa: { capacidad: number; porSegundo: number };
}

interface Canalizacion {
  proveedor: ProveedorMensajeria;
  interruptor: CircuitBreaker<[Mensaje], { proveedorMensajeId: string }>;
  limitador: LimitadorTasa;
}

// ESC-PED-02 (Disponibilidad) · patrón cloud Ambassador (8.1) · DEC-36 (9.5, iteración 4).
// Cubre fallas de segundos; las caídas largas las cubre la cola de ADR-TAC-PED-02 del worker.
// Núcleo del Ambassador: cada llamada saliente pasa por limitador de tasa → interruptor de
// circuito (opossum, uno por proveedor) → reintentos con backoff + jitter → timeout por intento.
export class EnviadorResiliente {
  private readonly enCurso = new Map<string, Promise<ResultadoEnvio>>();
  private readonly canales = new Map<Canal, Canalizacion>();
  private readonly idempotencia = new CacheIdempotencia<ResultadoEnvio>();

  constructor(proveedores: Record<Canal, ProveedorMensajeria>, politica: PoliticaProveedor) {
    for (const [canal, proveedor] of Object.entries(proveedores) as [
      Canal,
      ProveedorMensajeria,
    ][]) {
      const accion = (m: Mensaje) =>
        conReintentos(
          () =>
            conTimeout(
              proveedor.enviar(m, AbortSignal.timeout(politica.timeoutMs)),
              politica.timeoutMs,
            ),
          {
            ...politica.reintento,
            alReintentar: (intento, err) => {
              reintentos.inc({ canal });
              log('warn', 'Reintentando envío', { canal, intento, error: String(err) });
            },
          },
        );
      const interruptor = new CircuitBreaker(accion, {
        timeout: false, // el timeout se aplica por intento
        errorThresholdPercentage: politica.interruptor.umbralErrorPorcentaje,
        volumeThreshold: politica.interruptor.volumenMinimo,
        resetTimeout: politica.interruptor.esperaReaperturaMs,
        // Un rechazo definitivo (4xx) no indica que el proveedor esté caído
        errorFilter: (err) => err instanceof ErrorProveedor && !err.reintentable,
      });
      interruptor.on('open', () => {
        circuitoAbierto.set({ canal }, 1);
        log('error', 'Interruptor abierto', { canal, proveedor: proveedor.nombre });
      });
      interruptor.on('halfOpen', () => circuitoAbierto.set({ canal }, 0.5));
      interruptor.on('close', () => circuitoAbierto.set({ canal }, 0));
      circuitoAbierto.set({ canal }, 0);
      this.canales.set(canal, {
        proveedor,
        interruptor,
        limitador: new LimitadorTasa(politica.tasa.capacidad, politica.tasa.porSegundo),
      });
    }
  }

  estado(): Record<string, string> {
    return Object.fromEntries(
      [...this.canales].map(([canal, c]) => [
        canal,
        c.interruptor.opened ? 'abierto' : c.interruptor.halfOpen ? 'semiabierto' : 'cerrado',
      ]),
    );
  }

  async enviar(mensaje: Mensaje): Promise<ResultadoEnvio> {
    const clave = mensaje.canal + ':' + mensaje.idempotencyKey;
    const activo = this.enCurso.get(clave);
    if (activo) return activo;
    const envio = this.enviarUnaVez(mensaje, clave);
    this.enCurso.set(clave, envio);
    try {
      return await envio;
    } finally {
      this.enCurso.delete(clave);
    }
  }

  private async enviarUnaVez(mensaje: Mensaje, clave: string): Promise<ResultadoEnvio> {
    const previo = this.idempotencia.obtener(clave);
    if (previo) {
      envios.inc({ canal: mensaje.canal, resultado: 'duplicado' });
      return previo;
    }
    const c = this.canales.get(mensaje.canal);
    if (!c) throw new ErrorProveedor(`Canal ${mensaje.canal} no configurado`, false, 400);
    if (c.interruptor.opened) {
      envios.inc({ canal: mensaje.canal, resultado: 'circuito_abierto' });
      throw new CircuitoAbiertoError(`Circuito abierto para ${c.proveedor.nombre}`);
    }
    try {
      c.limitador.tomar();
    } catch (err) {
      envios.inc({ canal: mensaje.canal, resultado: 'limite_tasa' });
      throw err;
    }
    const fin = duracion.startTimer({ canal: mensaje.canal });
    try {
      const { proveedorMensajeId } = await c.interruptor.fire(mensaje);
      const resultado: ResultadoEnvio = { estado: 'enviado', proveedorMensajeId };
      this.idempotencia.guardar(clave, resultado);
      envios.inc({ canal: mensaje.canal, resultado: 'enviado' });
      return resultado;
    } catch (err) {
      if ((err as { code?: string }).code === 'EOPENBREAKER') {
        envios.inc({ canal: mensaje.canal, resultado: 'circuito_abierto' });
        throw new CircuitoAbiertoError(`Circuito abierto para ${c.proveedor.nombre}`);
      }
      envios.inc({ canal: mensaje.canal, resultado: 'error' });
      throw err;
    } finally {
      fin();
    }
  }

  cerrar(): void {
    for (const c of this.canales.values()) c.interruptor.shutdown();
  }
}
