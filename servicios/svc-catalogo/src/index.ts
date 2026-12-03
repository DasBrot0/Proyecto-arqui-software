import amqp from 'amqplib';
import { iniciarConsumidoresCatalogo } from './adaptadores/entrada/consumidores';
import { PublicadorOutbox } from './adaptadores/salida/mensajeria/publicador-outbox';
import { crearApp } from './app';
import { componer } from './composicion';
import { leerConfig } from './config';
import { ReaccionesCatalogo } from './dominio/casos-uso/eventos-entrantes';
import { log } from './observabilidad/log';

async function principal() {
  const config = leerConfig();
  // Sin DATABASE_URL arranca con adaptadores en memoria (demo de observabilidad 0.2.3)
  if (!config.databaseUrl) {
    log('warn', 'Sin DATABASE_URL: catálogo en memoria (solo demo)');
    crearApp({ porcentajeFallas: config.porcentajeFallas }).listen(config.puerto, () => {
      log('info', 'svc-catalogo escuchando en el puerto ' + config.puerto);
    });
    return;
  }
  const deps = await componer(config);

  if (config.rabbitmqUrl) {
    const conexion = await amqp.connect(config.rabbitmqUrl);
    const publicador = new PublicadorOutbox(
      deps.pool,
      await conexion.createConfirmChannel(),
      config.intervaloOutboxMs,
    );
    await publicador.iniciar();
    const reacciones = new ReaccionesCatalogo(deps.uow, deps.cache, (productoId, faltante) =>
      log('warn', 'Sobreventa: el pago confirmado superó el stock', { productoId, faltante }),
    );
    await iniciarConsumidoresCatalogo(await conexion.createChannel(), reacciones, deps.validador);
  } else {
    log('warn', 'Sin RABBITMQ_URL: no se publican ni consumen eventos');
  }

  const app = crearApp({
    ...deps,
    porcentajeFallas: config.porcentajeFallas,
    verificarListo: async () => {
      await deps.pool.query('SELECT 1');
    },
  });
  app.listen(config.puerto, () => {
    log('info', 'svc-catalogo escuchando en el puerto ' + config.puerto);
  });
}

principal().catch((err) => {
  log('error', 'No se pudo iniciar svc-catalogo', { error: String(err) });
  process.exit(1);
});
