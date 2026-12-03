// Punto de entrada de pagos-procesos: comprobantes electrónicos de las comisiones (RES-04).
// Emite los pendientes con el proveedor OSE/PSE (puerto ProveedorFacturacion) y reintenta los fallidos.
import { FacturacionSimulada } from '../adaptadores/salida/facturacion/facturacion-simulada';
import { ejecutarProceso } from '../composicion';
import { EmitirComprobantes } from '../dominio/casos-uso/procesos';

void ejecutarProceso('facturacion', async ({ uow }) => {
  // Solo existe el adaptador simulado; el del proveedor real se agrega detrás del mismo puerto
  return new EmitirComprobantes(uow, new FacturacionSimulada()).ejecutar();
});
