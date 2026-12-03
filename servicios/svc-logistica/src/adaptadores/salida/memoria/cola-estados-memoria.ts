import { ColaLlenaError } from '../../../api/webhooks';
import type { ServicioEnvios } from '../../../dominio/envios';
import type { ColaEstadosCourier, MensajeEstadoCourier } from '../../../dominio/puertos';
import { procesarEstado } from '../../entrada/consumidor-estados';

// Cola de estados en memoria (pruebas): guarda lo que encola el receptor; `drenar` lo procesa con
// la misma lógica del Consumidor de estados y devuelve el resultado o el error de cada mensaje.
export class ColaEstadosMemoria implements ColaEstadosCourier {
  readonly mensajes: MensajeEstadoCourier[] = [];
  llena = false;

  async encolar(mensaje: MensajeEstadoCourier): Promise<void> {
    if (this.llena) throw new ColaLlenaError('Cola de estados llena; reintente');
    this.mensajes.push(mensaje);
  }

  async drenar(envios: ServicioEnvios): Promise<(string | Error)[]> {
    const resultados: (string | Error)[] = [];
    while (this.mensajes.length) {
      try {
        resultados.push(await procesarEstado(envios, this.mensajes.shift()!));
      } catch (err) {
        resultados.push(err as Error);
      }
    }
    return resultados;
  }
}
