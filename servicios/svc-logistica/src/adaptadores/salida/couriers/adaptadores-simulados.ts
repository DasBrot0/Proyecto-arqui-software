import { randomBytes } from 'node:crypto';
import type { Envio } from '../../../dominio/modelo';
import type { AdaptadorCourier } from './fachada-courier';

// Adaptador simulado de un courier con API. Uno real haría POST /guias al courier por HTTPS con
// las credenciales de Secrets Manager (SECRETO_COURIERS) y traduciría su respuesta.
// porcentajeFallas y latenciaMs permiten probar el interruptor de circuito y la reasignación.
export class CourierApiSimulado implements AdaptadorCourier {
  readonly anuladas: string[] = [];

  constructor(
    private readonly prefijo: string,
    private readonly porcentajeFallas = 0,
    private readonly latenciaMs = 0,
    private readonly azar: () => number = Math.random,
  ) {}

  async generarGuia(_envio: Envio): Promise<string> {
    await this.simularRed();
    return `${this.prefijo}-${randomBytes(4).toString('hex').toUpperCase()}`;
  }

  async anularGuia(guia: string): Promise<void> {
    await this.simularRed();
    this.anuladas.push(guia);
  }

  private async simularRed() {
    if (this.latenciaMs > 0) await new Promise((r) => setTimeout(r, this.latenciaMs));
    if (this.azar() * 100 < this.porcentajeFallas) {
      throw new Error(`Courier ${this.prefijo} no disponible (simulado)`);
    }
  }
}

// Couriers que aún se integran por archivo: la guía se numera en Qhatu y viaja al courier en el
// manifiesto diario; sus estados vuelven en el archivo que procesa logistica-importador.
export class CourierArchivo implements AdaptadorCourier {
  async generarGuia(envio: Envio): Promise<string> {
    return `ARC-${envio.subpedidoId.slice(0, 8).toUpperCase()}`;
  }

  async anularGuia(_guia: string): Promise<void> {
    // La guía anulada no se incluye en el siguiente manifiesto
  }
}
