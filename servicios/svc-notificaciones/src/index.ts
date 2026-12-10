import amqp from 'amqplib';
import { iniciarCampanas } from './adaptadores/entrada/campanas';
import { EnviadorCampana } from './dominio/campanas';
import { iniciarConsumidores } from './adaptadores/entrada/consumidores';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { aplicarMigraciones } from './adaptadores/salida/postgres/migraciones';
import { crearPool } from './adaptadores/salida/postgres/pool';
import { PreferenciasPg } from './adaptadores/salida/postgres/preferencias-pg';
import { RegistroEnviosPg } from './adaptadores/salida/postgres/registro-envios-pg';
import { ClienteAmbassador, DirectorioPedidos } from './adaptadores/salida/rest/clientes-rest';
import { crearApp } from './app';
import { config } from './config';
import { Notificador } from './dominio/notificador';
import { log } from './observabilidad/log';

// Raíz de composición del worker de notificaciones.
async function main() {
  const pool = crearPool(config.databaseUrl);
  // Esquema propio dentro de la base `pedidos`; el control de migraciones también vive en él
  pool.on('connect', (cliente) => {
    void cliente.query('SET search_path TO notificaciones');
  });
  log('info', 'Migraciones aplicadas', { aplicadas: await aplicarMigraciones(pool) });

  const notificador = new Notificador(
    new DirectorioPedidos(config.pedidosUrl),
    new ClienteAmbassador(config.ambassadorUrl),
    new RegistroEnviosPg(pool),
    new PreferenciasPg(pool),
  );
  const conexion = await amqp.connect(config.rabbitmqUrl);
  const prioridad = { activas: 0 };
  const validador = new ValidadorEventos();
  for (let i = 0; i < 2; i++)
    await iniciarConsumidores(
      await conexion.createConfirmChannel(),
      notificador,
      validador,
      prioridad,
    );
  await iniciarCampanas(
    await conexion.createConfirmChannel(),
    new EnviadorCampana(new ClienteAmbassador(config.ambassadorUrl), new RegistroEnviosPg(pool)),
    validador,
    prioridad,
  );

  crearApp().listen(config.puerto, () =>
    log('info', `svc-notificaciones (salud y métricas) en el puerto ${config.puerto}`),
  );
}

main().catch((err) => {
  log('error', 'svc-notificaciones no pudo iniciar', { error: String(err) });
  process.exit(1);
});
