import { CifradorAesGcm } from './adaptadores/salida/cifrado/cifrador-aes';
import {
  CourierApiSimulado,
  CourierArchivo,
  leerFallasPorCourier,
} from './adaptadores/salida/couriers/adaptadores-simulados';
import { FachadaCourier } from './adaptadores/salida/couriers/fachada-courier';
import { webhookAndino } from './adaptadores/salida/couriers/formatos-webhook';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { AlmacenLogisticaPg } from './adaptadores/salida/postgres/almacen-pg';
import { aplicarMigraciones } from './adaptadores/salida/postgres/migraciones';
import { crearPool } from './adaptadores/salida/postgres/pool';
import { config } from './config';
import { ServicioCotizacion } from './dominio/cotizacion';
import { ServicioEnvios } from './dominio/envios';
import { log } from './observabilidad/log';

// Raíz de composición común a svc-logistica y logistica-importador (misma imagen)
export async function componer() {
  const pool = crearPool(config.databaseUrl);
  const aplicadas = await aplicarMigraciones(pool);
  log('info', 'Migraciones aplicadas', { aplicadas });
  const validador = new ValidadorEventos();
  const uow = new AlmacenLogisticaPg(pool, validador);
  // Fallas simuladas por courier (palanca de demo de ESC-LOG-01); sin valor, el porcentaje global
  const fallas = leerFallasPorCourier(config.fallasPorCourier);
  const f = (id: string) => fallas[id] ?? config.porcentajeFallasCouriers;
  const fachada = new FachadaCourier(
    {
      'courier-rapido': new CourierApiSimulado('RAP', f('courier-rapido')),
      'courier-andino': new CourierApiSimulado(
        'AND',
        f('courier-andino'),
        0,
        Math.random,
        webhookAndino,
      ),
      // Adaptador de API para migrar courier-provincia de ARCHIVO a API (Strangler Fig)
      'courier-provincia': new CourierApiSimulado('PRV', f('courier-provincia')),
    },
    new CourierArchivo(),
  );
  const envios = new ServicioEnvios(uow, fachada, new CifradorAesGcm(config.claveMaestra), log);
  return { pool, validador, uow, envios, cotizacion: new ServicioCotizacion(uow) };
}
