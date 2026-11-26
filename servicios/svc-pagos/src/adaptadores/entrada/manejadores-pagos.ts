import type { EjecutorCompensaciones } from '../../dominio/casos-uso/compensaciones';
import type {
  CustodiaReembolsos,
  DatosDisputaAbierta,
  DatosDisputaResuelta,
  DatosEntregaConfirmada,
  DatosPedidoCancelado,
} from '../../dominio/casos-uso/custodia';
import type { EventoDominio } from '../../dominio/eventos';
import { log } from '../../observabilidad/log';
import { compensaciones } from '../../observabilidad/metricas';
import type { ManejadorEvento } from './consumidor-eventos';

// Cola durable de Pagos; se enlaza a qhatu.eventos con <Evento>.v1 de cada manejador
export const COLA_PAGOS = 'pagos.eventos';

// Traduce los eventos de la cola `pagos.eventos` a los casos de uso de Custodia y reembolsos.
// Tras registrar una compensación se intenta ejecutarla de inmediato; si falla, la reintentan el
// ejecutor periódico y el proceso de liberación.
export function crearManejadoresPagos(
  custodia: CustodiaReembolsos,
  ejecutor: EjecutorCompensaciones,
): Record<string, ManejadorEvento> {
  const ejecutarCompensaciones = () => {
    ejecutor
      .ejecutarPendientes()
      .then((r) => {
        compensaciones.inc({ resultado: 'ejecutada' }, r.ejecutadas);
        compensaciones.inc({ resultado: 'fallida' }, r.fallidas);
      })
      .catch((err) => log('error', 'Falló la ejecución de compensaciones', { error: String(err) }));
  };
  return {
    EntregaConfirmada: async (e) => {
      await custodia.entregaConfirmada(e as unknown as EventoDominio<DatosEntregaConfirmada>);
    },
    DisputaAbierta: async (e) => {
      await custodia.disputaAbierta(e as unknown as EventoDominio<DatosDisputaAbierta>);
    },
    DisputaResuelta: async (e) => {
      if (await custodia.disputaResuelta(e as unknown as EventoDominio<DatosDisputaResuelta>)) {
        ejecutarCompensaciones();
      }
    },
    PedidoCancelado: async (e) => {
      if (await custodia.pedidoCancelado(e as unknown as EventoDominio<DatosPedidoCancelado>)) {
        ejecutarCompensaciones();
      }
    },
  };
}
