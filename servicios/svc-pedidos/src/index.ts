import amqp from 'amqplib';
import Redis from 'ioredis';
import { iniciarConsumidores } from './adaptadores/entrada/consumidores';
import { PublicadorOutbox } from './adaptadores/salida/mensajeria/publicador-outbox';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { aplicarMigraciones } from './adaptadores/salida/postgres/migraciones';
import { crearPool } from './adaptadores/salida/postgres/pool';
import {
  RepositorioPedidosPg,
  UnidadDeTrabajoPg,
} from './adaptadores/salida/postgres/repositorio-pedidos-pg';
import { CarritoRedis } from './adaptadores/salida/redis/carrito-redis';
import {
  ClienteCatalogo,
  ClienteLogistica,
  ClientePagos,
} from './adaptadores/salida/rest/clientes-rest';
import { crearApp } from './app';
import { config } from './config';
import { CasosUsoCarrito } from './dominio/casos-uso/carrito';
import { Checkout } from './dominio/casos-uso/checkout';
import { SagaCompra } from './dominio/casos-uso/saga-compra';
import { MaquinaEstados } from './dominio/estados';
import { log } from './observabilidad/log';

// Raíz de composición: une el dominio con los adaptadores reales.
async function main() {
  const pool = crearPool(config.databaseUrl);
  const aplicadas = await aplicarMigraciones(pool);
  log('info', 'Migraciones aplicadas', { aplicadas });

  const validador = new ValidadorEventos();
  const pedidos = new RepositorioPedidosPg(pool);
  const uow = new UnidadDeTrabajoPg(pool, validador);
  const maquina = new MaquinaEstados(await pedidos.transiciones());
  const carritos = new CarritoRedis(new Redis(config.redisUrl, { maxRetriesPerRequest: 2 }));
  const catalogo = new ClienteCatalogo(config.catalogoUrl);

  const saga = new SagaCompra(uow, maquina);
  const cotizador = new ClienteLogistica(
    config.logisticaUrl,
    config.tarifasRespaldo,
    config.tarifaRespaldoPorDefecto,
  );
  const checkout = new Checkout({
    catalogo,
    cotizador,
    cobros: new ClientePagos(config.pagosUrl),
    carritos,
    pedidos,
    uow,
    distritoOrigen: config.distritoOrigen,
  });

  const conexion = await amqp.connect(config.rabbitmqUrl);
  await new PublicadorOutbox(pool, await conexion.createConfirmChannel()).iniciar();
  await iniciarConsumidores(await conexion.createChannel(), saga, validador);

  crearApp({
    carrito: new CasosUsoCarrito(carritos, catalogo, cotizador, config.distritoOrigen),
    checkout,
    saga,
    pedidos,
  }).listen(config.puerto, () =>
    log('info', `svc-pedidos escuchando en el puerto ${config.puerto}`),
  );
}

main().catch((err) => {
  log('error', 'svc-pedidos no pudo iniciar', { error: String(err) });
  process.exit(1);
});
