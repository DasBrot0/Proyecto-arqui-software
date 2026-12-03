import CircuitBreaker from 'opossum';
import { Gauge } from 'prom-client';
import type { Courier as DatosCourier, Envio } from '../../../dominio/modelo';
import { ReglaNegocioError } from '../../../dominio/errores';
import type { Courier, NotificacionCourier } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';
import { registro } from '../../../observabilidad/metricas';

// Adaptador de un courier concreto: traduce su API (o su archivo) al vocabulario de Qhatu
// (ADR-TAC-LOG-07). Los adaptadores de API leen además el JSON de su webhook.
export interface AdaptadorCourier {
  generarGuia(envio: Envio): Promise<string>;
  anularGuia(guia: string): Promise<void>;
  parsearWebhook?(cuerpo: Record<string, unknown>): NotificacionCourier;
}

// ESC-LOG-01 (disponibilidad), iteración 3 de ADD (9.4), ADR-LOG-05 + ADR-TAC-LOG-01.
// Valores de ADR-LOG-05 / DEC-31: 5 s por llamada; se abre con 50% de fallas en una ventana de
// 60 s con al menos 5 llamadas; a los 60 s deja pasar una llamada de prueba.
export interface OpcionesInterruptor {
  timeout: number; // 5 s por llamada (ADR-LOG-05, ADR-TAC-LOG-01)
  errorThresholdPercentage: number;
  resetTimeout: number;
  volumeThreshold: number;
  rollingCountTimeout?: number;
}

const interruptorAbierto = new Gauge({
  name: 'courier_interruptor_abierto',
  help: '1 si el interruptor de circuito del courier está abierto',
  labelNames: ['courier'] as const,
  registers: [registro],
});

// ESC-STRANGLER-01 (mantenibilidad, 0.3.4) y DEC-29 (9.4.3); patrón documentado en 8.4.
// Fachada del puerto Courier (Strangler Fig): el resto del servicio llama siempre a esta fachada,
// que enruta por courier según su `modo_integracion`. Los couriers en API usan su adaptador HTTP
// (con un interruptor de circuito propio, opossum); los que siguen en ARCHIVO generan la guía
// localmente y reportan sus estados por el importador. Migrar un courier es cambiar la marca.
export class FachadaCourier implements Courier {
  private readonly interruptores = new Map<
    string,
    CircuitBreaker<[() => Promise<unknown>], unknown>
  >();

  constructor(
    private readonly adaptadoresApi: Record<string, AdaptadorCourier>,
    private readonly adaptadorArchivo: AdaptadorCourier,
    private readonly opciones: OpcionesInterruptor = {
      timeout: 5000,
      errorThresholdPercentage: 50,
      resetTimeout: 60_000,
      volumeThreshold: 5,
      rollingCountTimeout: 60_000,
    },
  ) {}

  generarGuia(courier: DatosCourier, envio: Envio): Promise<string> {
    if (courier.modoIntegracion === 'ARCHIVO') return this.adaptadorArchivo.generarGuia(envio);
    const adaptador = this.adaptadorApi(courier);
    return this.interruptor(courier.id).fire(() => adaptador.generarGuia(envio)) as Promise<string>;
  }

  async anularGuia(courier: DatosCourier, guia: string): Promise<void> {
    if (courier.modoIntegracion === 'ARCHIVO') return this.adaptadorArchivo.anularGuia(guia);
    const adaptador = this.adaptadorApi(courier);
    await this.interruptor(courier.id).fire(() => adaptador.anularGuia(guia));
  }

  // El webhook solo existe para couriers en API; cada uno se lee con su propio adaptador
  parsearWebhook(courier: DatosCourier, cuerpo: Record<string, unknown>): NotificacionCourier {
    if (courier.modoIntegracion === 'ARCHIVO') {
      throw new ReglaNegocioError(
        'El courier está integrado por archivo; su webhook no está activo',
      );
    }
    const adaptador = this.adaptadoresApi[courier.id];
    if (!adaptador?.parsearWebhook) {
      throw new ReglaNegocioError(`El courier ${courier.id} no tiene lector de webhook`);
    }
    return adaptador.parsearWebhook(cuerpo);
  }

  estaAbierto(courierId: string): boolean {
    return this.interruptores.get(courierId)?.opened ?? false;
  }

  private adaptadorApi(courier: DatosCourier): AdaptadorCourier {
    const adaptador = this.adaptadoresApi[courier.id];
    if (!adaptador) throw new Error(`El courier ${courier.id} no tiene adaptador de API`);
    return adaptador;
  }

  private interruptor(courierId: string) {
    let interruptor = this.interruptores.get(courierId);
    if (!interruptor) {
      interruptor = new CircuitBreaker((operacion: () => Promise<unknown>) => operacion(), {
        ...this.opciones,
        name: courierId,
      });
      interruptor.on('open', () => {
        interruptorAbierto.set({ courier: courierId }, 1);
        log('warn', 'Interruptor de circuito abierto', { courier: courierId });
      });
      interruptor.on('close', () => interruptorAbierto.set({ courier: courierId }, 0));
      this.interruptores.set(courierId, interruptor);
    }
    return interruptor;
  }
}
