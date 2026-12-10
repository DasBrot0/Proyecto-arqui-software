import amqp from 'amqplib';
import Redis from 'ioredis';
import { consumirEntregas } from './adaptadores/entrada/entrega-confirmada';
import { CifradorAesGcm } from './adaptadores/salida/cifrado/cifrador-aes';
import { PublicadorOutbox } from './adaptadores/salida/mensajeria/publicador-outbox';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { AlmacenVendedoresPg } from './adaptadores/salida/postgres/almacen-pg';
import { aplicarMigraciones } from './adaptadores/salida/postgres/migraciones';
import { crearPool } from './adaptadores/salida/postgres/pool';
import { CacheRedis } from './adaptadores/salida/redis/cache-redis';
import { crearProveedorIdentidad } from './adaptadores/salida/terceros/fabrica-proveedor';
import { crearApp } from './app';
import { config } from './config';
import { ServicioDisputas } from './dominio/disputas';
import { ServicioResenas } from './dominio/resenas';
import { sinCache } from './dominio/puertos';
import { ServicioVendedores } from './dominio/vendedores';
import { log } from './observabilidad/log';

// Raíz de composición: aquí se eligen los adaptadores de cada puerto.
async function main() {
  const pool = crearPool(config.databaseUrl);
  const aplicadas = await aplicarMigraciones(pool);
  log('info', 'Migraciones aplicadas', { aplicadas });

  const validador = new ValidadorEventos();
  const uow = new AlmacenVendedoresPg(pool, validador);
  const redis = config.redisUrl
    ? new Redis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false })
    : undefined;
  redis?.on('error', (err) => log('warn', 'Redis no disponible', { error: String(err) }));
  const cache = redis ? new CacheRedis(redis) : sinCache;
  const vendedores = new ServicioVendedores(
    uow,
    crearProveedorIdentidad({
      tipo: config.proveedorIdentidad,
      url: config.proveedorIdentidadUrl,
      porcentajeFallas: config.porcentajeFallasIdentidad,
    }),
    new CifradorAesGcm(config.claveMaestra),
    undefined,
    cache,
  );
  const resenas = new ServicioResenas(uow, undefined, cache);
  const disputas = new ServicioDisputas(uow, config.diasPeriodoReclamo);

  const conexion = await amqp.connect(config.rabbitmqUrl);
  const canalPublicacion = await conexion.createConfirmChannel();
  await new PublicadorOutbox(pool, canalPublicacion, config.intervaloOutboxMs).iniciar();
  await consumirEntregas(await conexion.createChannel(), validador, resenas);

  // Verificación de identidad asíncrona con reintentos (ESC-VEN-01; ADR-VEN-02, ADR-TAC-VEN-01).
  // En la demo: tarea periódica (INTERVALO_VERIFICACION_MS, 5 s); la cola RabbitMQ es mejora.
  setInterval(() => {
    vendedores
      .verificarPendientes()
      .then((r) => {
        if (r.alterados > 0) {
          log('error', 'Documento cifrado alterado: registro enviado a revisión manual', r);
        } else if (r.verificados + r.observados + r.reintentos > 0) {
          log('info', 'Verificación', r);
        }
      })
      .catch((err) => log('error', 'Falló la verificación de identidad', { error: String(err) }));
  }, config.intervaloVerificacionMs);

  crearApp({ vendedores, resenas, disputas, auditoria: uow }).listen(config.puerto, () => {
    log('info', `svc-vendedores escuchando en el puerto ${config.puerto}`);
  });
}

main().catch((err) => {
  log('error', 'No se pudo iniciar svc-vendedores', { error: String(err) });
  process.exit(1);
});
