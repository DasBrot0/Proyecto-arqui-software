import amqp from 'amqplib';
import type { Pool } from 'pg';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { PasarelaMercadoPago } from './adaptadores/salida/pasarela/pasarela-mercadopago';
import { PasarelaSimulada } from './adaptadores/salida/pasarela/pasarela-simulada';
import { aplicarMigraciones } from './adaptadores/salida/postgres/migraciones';
import { crearPool } from './adaptadores/salida/postgres/pool';
import { UnidadDeTrabajoPg } from './adaptadores/salida/postgres/repositorios-pg';
import { leerConfiguracion, type Configuracion } from './config';
import { log } from './observabilidad/log';

export async function conectarRabbit(url: string, intentos = 10) {
  for (let i = 1; ; i++) {
    try {
      return await amqp.connect(url);
    } catch (err) {
      if (i >= intentos) throw err;
      log('warn', 'RabbitMQ no disponible; se reintenta', { intento: i });
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

// Contexto de un proceso programado (pagos-procesos): corre una vez y termina. Los eventos que
// genera quedan en el outbox y los publica svc-pagos.
export async function ejecutarProceso(
  nombre: string,
  tarea: (contexto: {
    uow: UnidadDeTrabajoPg;
    pasarela: PasarelaPagos;
    config: Configuracion;
  }) => Promise<unknown>,
): Promise<void> {
  const config = leerConfiguracion();
  const pool: Pool = crearPool(config.databaseUrl);
  try {
    await aplicarMigraciones(pool);
    const uow = new UnidadDeTrabajoPg(pool, new ValidadorEventos());
    const resultado = await tarea({ uow, pasarela: crearPasarela(config), config });
    log('info', `Proceso ${nombre} terminado`, { resultado });
  } catch (err) {
    log('error', `Proceso ${nombre} falló`, { error: String(err) });
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
import { ConfirmarPago, IniciarCobro, VerificarCobrosPendientes } from './dominio/casos-uso/cobros';
import { EjecutorCompensaciones } from './dominio/casos-uso/compensaciones';
import { CustodiaReembolsos } from './dominio/casos-uso/custodia';
import type { PasarelaPagos, UnidadDeTrabajo } from './dominio/puertos';

// Elige el adaptador de la pasarela por configuración (capa anticorrupción, ESC-PAG-11).
export function crearPasarela(config: Configuracion): PasarelaPagos {
  if (config.pasarelaAdaptador === 'mercadopago') {
    if (!config.mercadopagoAccessToken) {
      throw new Error('PASARELA_ADAPTADOR=mercadopago requiere MERCADOPAGO_ACCESS_TOKEN');
    }
    return new PasarelaMercadoPago(config.mercadopagoAccessToken);
  }
  return new PasarelaSimulada({
    resultado: config.pasarelaSimuladaResultado,
    webhookUrl: config.pasarelaSimuladaWebhookUrl,
    secretoWebhook: config.pasarelaSecretoWebhook,
  });
}

export interface CasosUso {
  iniciarCobro: IniciarCobro;
  confirmarPago: ConfirmarPago;
  verificarPendientes: VerificarCobrosPendientes;
  custodia: CustodiaReembolsos;
  ejecutor: EjecutorCompensaciones;
}

export function crearCasosUso(
  uow: UnidadDeTrabajo,
  pasarela: PasarelaPagos,
  config: Pick<
    Configuracion,
    'tasaComisionPorDefecto' | 'diasPeriodoReclamo' | 'maxIntentosCompensacion'
  >,
): CasosUso {
  const iniciarCobro = new IniciarCobro(uow, pasarela, config.tasaComisionPorDefecto);
  const confirmarPago = new ConfirmarPago(uow, pasarela);
  return {
    iniciarCobro,
    confirmarPago,
    verificarPendientes: new VerificarCobrosPendientes(uow, iniciarCobro, confirmarPago),
    custodia: new CustodiaReembolsos(uow, config.diasPeriodoReclamo),
    ejecutor: new EjecutorCompensaciones(uow, pasarela, config.maxIntentosCompensacion),
  };
}
