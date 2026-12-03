import { createHash } from 'node:crypto';
import { firmarCuerpo } from '../../../dominio/firma-webhook';
import type { EstadoPasarela, PasarelaPagos, ResultadoReporte } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';

export interface OpcionesPasarelaSimulada {
  resultado?: EstadoPasarela; // estado con el que responde consultarEstado
  webhookUrl?: string; // si se indica, envía el webhook firmado como lo haría la pasarela real
  secretoWebhook?: string;
  retrasoWebhookMs?: number;
  fallarReembolsos?: number; // cuántos reembolsos fallan antes de funcionar (pruebas)
}

interface CobroSimulado {
  referencia: string;
  montoCentimos: number;
  creadoEn: Date;
}

// Adaptador simulado del puerto PasarelaPagos para desarrollo y pruebas. Se elige con
// PASARELA_ADAPTADOR=simulada. Deduplica cobros y reembolsos por clave idempotente como la real.
export class PasarelaSimulada implements PasarelaPagos {
  readonly nombre = 'simulada';
  readonly cobros = new Map<string, CobroSimulado>();
  readonly reembolsos = new Map<string, { reembolsoId: string; montoCentimos: number }>();
  private fallosRestantes: number;

  constructor(private readonly opciones: OpcionesPasarelaSimulada = {}) {
    this.fallosRestantes = opciones.fallarReembolsos ?? 0;
  }

  set resultado(valor: EstadoPasarela) {
    this.opciones.resultado = valor;
  }

  async crearCobro(s: {
    cobroId: string;
    pedidoId: string;
    montoCentimos: number;
    idempotencyKey: string;
  }): Promise<{ referencia: string; urlPago?: string }> {
    const referencia = `sim-${s.idempotencyKey}`;
    if (!this.cobros.has(referencia)) {
      this.cobros.set(referencia, {
        referencia,
        montoCentimos: s.montoCentimos,
        creadoEn: new Date(),
      });
      this.notificar(referencia);
    }
    return { referencia, urlPago: `https://pasarela.simulada.local/pagar/${referencia}` };
  }

  async consultarEstado(referencia: string) {
    const estado = this.opciones.resultado ?? 'aprobado';
    return {
      estado,
      montoCentimos: this.cobros.get(referencia)?.montoCentimos,
      motivo: estado === 'rechazado' ? 'fondos insuficientes (simulado)' : undefined,
    };
  }

  async reembolsar(s: { idempotencyKey: string; referencia: string; montoCentimos: number }) {
    if (this.fallosRestantes > 0) {
      this.fallosRestantes--;
      throw new Error('Pasarela no disponible (falla simulada)');
    }
    const previo = this.reembolsos.get(s.idempotencyKey);
    if (previo) return { reembolsoId: previo.reembolsoId };
    const reembolsoId =
      'sim-reembolso-' + createHash('sha256').update(s.idempotencyKey).digest('hex').slice(0, 16);
    this.reembolsos.set(s.idempotencyKey, { reembolsoId, montoCentimos: s.montoCentimos });
    return { reembolsoId };
  }

  async obtenerReporte(desde: Date, hasta: Date): Promise<ResultadoReporte[]> {
    const estado = this.opciones.resultado ?? 'aprobado';
    return [...this.cobros.values()]
      .filter((c) => c.creadoEn >= desde && c.creadoEn < hasta)
      .map((c) => ({ referencia: c.referencia, montoCentimos: c.montoCentimos, estado }));
  }

  private notificar(referencia: string): void {
    const { webhookUrl, secretoWebhook, retrasoWebhookMs = 500 } = this.opciones;
    if (!webhookUrl || !secretoWebhook) return;
    setTimeout(() => {
      const cuerpo = JSON.stringify({ referencia });
      fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-firma': firmarCuerpo(cuerpo, secretoWebhook),
        },
        body: cuerpo,
      }).catch((err) =>
        log('warn', 'No se pudo enviar el webhook simulado', { error: String(err) }),
      );
    }, retrasoWebhookMs);
  }
}
