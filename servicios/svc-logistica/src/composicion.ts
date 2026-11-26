import { CifradorAesGcm } from './adaptadores/salida/cifrado/cifrador-aes';
import {
  CourierApiSimulado,
  CourierArchivo,
} from './adaptadores/salida/couriers/adaptadores-simulados';
import { FachadaCourier } from './adaptadores/salida/couriers/fachada-courier';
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
  const fachada = new FachadaCourier(
    {
      'courier-rapido': new CourierApiSimulado('RAP', config.porcentajeFallasCouriers),
      'courier-andino': new CourierApiSimulado('AND', config.porcentajeFallasCouriers),
    },
    new CourierArchivo(),
  );
  const envios = new ServicioEnvios(uow, fachada, new CifradorAesGcm(config.claveMaestra), log);
  return { pool, validador, uow, envios, cotizacion: new ServicioCotizacion(uow) };
}
