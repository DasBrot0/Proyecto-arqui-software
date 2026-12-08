import { createHash, randomUUID } from 'node:crypto';
import type {
  ConsultaCobro,
  EstadoConsultado,
  EstadoPasarela,
  NotificacionWebhook,
  PasarelaPagos,
  ResultadoReporte,
  ResultadoWebhook,
} from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';
import { firmarXSignature, verificarXSignature } from './x-signature';

export interface OpcionesPasarelaSimulada {
  resultado?: EstadoPasarela; // estado con el que responde consultarEstado
  webhookUrl?: string; // si se indica, envía el webhook firmado como lo haría la pasarela real
  secretoWebhook?: string;
  retrasoWebhookMs?: number;
  fallarReembolsos?: number; // cuántos reembolsos fallan antes de funcionar (pruebas)
  // ESC-PAG-01: la pasarela registra el cargo, pero su respuesta (y el webhook) tardan este tiempo.
  // Con un valor mayor que el tiempo de espera (10 s) simula «la pasarela no responde».
  retrasoCobroMs?: number;
}

interface CobroSimulado {
  referencia: string;
  montoCentimos: number;
  creadoEn: Date;
}

// Adaptador simulado del puerto PasarelaPagos para desarrollo y pruebas. Se elige con
// PASARELA_ADAPTADOR=simulada. Deduplica cobros y reembolsos por clave idempotente como la real y
// firma sus webhooks con el mismo esquema `x-signature` (ts + v1) que Mercado Pago.
export class PasarelaSimulada implements PasarelaPagos {
  readonly nombre = 'simulada';
  readonly cobros = new Map<string, CobroSimulado>();
  readonly reembolsos = new Map<string, { reembolsoId: string; montoCentimos: number }>();
  // Cantidad de cargos realmente creados (evidencia de «0 cobros duplicados»)
  cargosCreados = 0;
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
    const retraso = this.opciones.retrasoCobroMs ?? 0;
    if (!this.cobros.has(referencia)) {
      this.cobros.set(referencia, {
        referencia,
        montoCentimos: s.montoCentimos,
        creadoEn: new Date(),
      });
      this.cargosCreados++;
      log('info', 'Pasarela simulada: cargo creado', {
        referencia,
        cargosCreados: this.cargosCreados,
        retrasoRespuestaMs: retraso,
      });
      this.notificar(referencia, retraso);
    }
    if (retraso > 0) await new Promise((r) => setTimeout(r, retraso));
    return { referencia, urlPago: `https://pasarela.simulada.local/pagar/${referencia}` };
  }

  // Solo lectura: busca el cargo por referencia o, si no la hay, por la clave idempotente.
  async consultarEstado(c: ConsultaCobro): Promise<EstadoConsultado> {
    const referencia = c.referencia ?? `sim-${c.idempotencyKey}`;
    const cobro = this.cobros.get(referencia);
    if (!cobro) return { estado: 'inexistente' };
    const estado = this.opciones.resultado ?? 'aprobado';
    return {
      estado,
      referencia,
      montoCentimos: cobro.montoCentimos,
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

  // Cuerpo `{ "referencia": "..." }`; firma `x-signature` sobre id = referencia (ESC-PAG-06).
  async verificarWebhook(n: NotificacionWebhook): Promise<ResultadoWebhook> {
    let referencia: unknown;
    try {
      referencia = (JSON.parse(n.cuerpo.toString('utf8')) as { referencia?: unknown })?.referencia;
    } catch {
      referencia = undefined;
    }
    const declarada = typeof referencia === 'string' && referencia !== '' ? referencia : undefined;
    if (!n.cabeceras['x-signature']) {
      return { valida: false, motivo: 'firma_invalida', referencia: declarada };
    }
    if (!declarada) return { valida: false, motivo: 'formato' };
    const r = verificarXSignature({
      id: declarada,
      cabeceraFirma: n.cabeceras['x-signature'],
      requestId: n.cabeceras['x-request-id'],
      secreto: this.opciones.secretoWebhook ?? '',
      ahora: n.ahora,
    });
    return r.valida ? r : { ...r, referencia: declarada };
  }

  async obtenerReporte(desde: Date, hasta: Date): Promise<ResultadoReporte[]> {
    const estado = this.opciones.resultado ?? 'aprobado';
    return [...this.cobros.values()]
      .filter((c) => c.creadoEn >= desde && c.creadoEn < hasta)
      .map((c) => ({ referencia: c.referencia, montoCentimos: c.montoCentimos, estado }));
  }

  private notificar(referencia: string, retrasoCobroMs: number): void {
    const { webhookUrl, secretoWebhook, retrasoWebhookMs = 500 } = this.opciones;
    if (!webhookUrl || !secretoWebhook) return;
    setTimeout(() => {
      const cuerpo = JSON.stringify({ referencia });
      const requestId = randomUUID();
      fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': requestId,
          'x-signature': firmarXSignature(
            referencia,
            requestId,
            Math.floor(Date.now() / 1000),
            secretoWebhook,
          ),
        },
        body: cuerpo,
      }).catch((err) =>
        log('warn', 'No se pudo enviar el webhook simulado', { error: String(err) }),
      );
    }, retrasoCobroMs + retrasoWebhookMs);
  }
}
