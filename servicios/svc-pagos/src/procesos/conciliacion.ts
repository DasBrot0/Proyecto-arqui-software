// Punto de entrada de pagos-procesos: conciliación diaria con la pasarela (03:00).
// Concilia el día anterior (o FECHA_CONCILIACION=AAAA-MM-DD) y registra las diferencias.
import { ejecutarProceso } from '../composicion';
import { ConciliarTransacciones } from '../dominio/casos-uso/procesos';

void ejecutarProceso('conciliacion', async ({ uow, pasarela }) => {
  const dia = process.env.FECHA_CONCILIACION
    ? new Date(`${process.env.FECHA_CONCILIACION}T00:00:00Z`)
    : new Date(Date.now() - 24 * 60 * 60 * 1000);
  const c = await new ConciliarTransacciones(uow, pasarela).ejecutar(dia);
  return { fecha: c.fecha, cobrosRevisados: c.cobrosRevisados, diferencias: c.diferencias.length };
});
