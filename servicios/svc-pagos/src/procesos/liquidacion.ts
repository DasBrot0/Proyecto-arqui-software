// Punto de entrada de pagos-procesos: liquidación semanal a vendedores (lunes 02:00).
// Genera las órdenes de transferencia de los saldos liberados en lotes de 500 vendedores; los
// saldos negativos (ajustes por reembolsos posteriores a la liberación) se arrastran.
// ESC-PAG-04 (rendimiento), ADR-TAC-PAG-04 (programar recursos) y ADR-PAG-04 (proceso aparte del
// checkout). `ejecutarProceso` registra `duracionMs`: en local es una medición solo referencial.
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
