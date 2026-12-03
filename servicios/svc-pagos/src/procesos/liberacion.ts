// Punto de entrada de pagos-procesos: liberación de fondos (cada hora, EventBridge Scheduler).
// Libera los subpedidos cuyo periodo de reclamo venció sin disputa y reintenta las compensaciones
// (reembolsos) que quedaron pendientes o fallidas.
import { ejecutarProceso } from '../composicion';
import { EjecutorCompensaciones } from '../dominio/casos-uso/compensaciones';
import { LiberarFondos } from '../dominio/casos-uso/procesos';

void ejecutarProceso('liberacion', async ({ uow, pasarela, config }) => {
  const compensaciones = await new EjecutorCompensaciones(
    uow,
    pasarela,
    config.maxIntentosCompensacion,
  ).ejecutarPendientes();
  const liberacion = await new LiberarFondos(uow).ejecutar(new Date());
  return { ...liberacion, compensaciones };
});
