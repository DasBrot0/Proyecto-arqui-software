// Punto de entrada de pagos-procesos: liquidación semanal a vendedores (lunes 02:00).
// Genera las órdenes de transferencia de los saldos liberados en lotes de 500 vendedores; los
// saldos negativos (ajustes por reembolsos posteriores a la liberación) se arrastran.
import { ejecutarProceso } from '../composicion';
import { LiquidarVendedores } from '../dominio/casos-uso/procesos';

void ejecutarProceso('liquidacion', async ({ uow }) => {
  const { liquidacion, saldosNegativos } = await new LiquidarVendedores(uow).ejecutar(new Date());
  return {
    liquidacionId: liquidacion.id,
    vendedores: liquidacion.vendedores,
    totalCentimos: liquidacion.totalCentimos,
    saldosNegativos,
  };
});
