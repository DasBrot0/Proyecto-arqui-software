import { iniciarConsumidor } from './adaptadores/entrada/consumidor-eventos';
import { COLA_PAGOS, crearManejadoresPagos } from './adaptadores/entrada/manejadores-pagos';
import { PublicadorOutbox } from './adaptadores/salida/mensajeria/publicador-outbox';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { aplicarMigraciones } from './adaptadores/salida/postgres/migraciones';
import { crearPool } from './adaptadores/salida/postgres/pool';
import { UnidadDeTrabajoPg } from './adaptadores/salida/postgres/repositorios-pg';
import { crearApp } from './app';
import { conectarRabbit, crearCasosUso, crearPasarela } from './composicion';
import { leerConfiguracion } from './config';
import { log } from './observabilidad/log';
import { cobrosVerificacion, compensaciones } from './observabilidad/metricas';

// Raíz de composición de svc-pagos: PostgreSQL, RabbitMQ (outbox + consumidor), pasarela y HTTP.
function repetir(nombre: string, ms: number, tarea: () => Promise<unknown>): void {
  setInterval(() => {
    tarea().catch((err) => log('error', `Falló la tarea ${nombre}`, { error: String(err) }));
  }, ms);
}

async function main() {
  const config = leerConfiguracion();
  if (!config.pasarelaSecretoWebhook) {
    log('warn', 'PASARELA_SECRETO_WEBHOOK vacío: todos los webhooks serán rechazados');
  }
  const pool = crearPool(config.databaseUrl);
  const aplicadas = await aplicarMigraciones(pool);
  log('info', 'Migraciones aplicadas', { aplicadas });

  const validador = new ValidadorEventos();
  const uow = new UnidadDeTrabajoPg(pool, validador);
  const pasarela = crearPasarela(config);
  const casos = crearCasosUso(uow, pasarela, config, {
    sinRespuesta: (cobro, error) => {
      cobrosVerificacion.inc({ resultado: 'sin_respuesta' });
      log('warn', 'La pasarela no respondió al cargo: el cobro queda pendiente y se consultará', {
        cobroId: cobro.id,
        pedidoId: cobro.pedidoId,
        error,
      });
    },
    resueltoPorConsulta: (cobro, estado) => {
      cobrosVerificacion.inc({ resultado: `resuelto_${estado}` });
      log('info', 'Cobro pendiente resuelto por consulta de estado (sin repetir el cargo)', {
        cobroId: cobro.id,
        estado,
        segundosDesdeCreacion: Math.round((Date.now() - cobro.creadoEn.getTime()) / 1000),
      });
    },
    revisionManual: (cobro) => {
      cobrosVerificacion.inc({ resultado: 'revision_manual' });
      log('error', 'Cobro sin estado final tras el tiempo máximo: revisión manual', {
        cobroId: cobro.id,
        pedidoId: cobro.pedidoId,
      });
    },
  });

  const conexion = await conectarRabbit(config.rabbitmqUrl);
  const publicador = new PublicadorOutbox(pool, await conexion.createConfirmChannel());
  await publicador.iniciar();
  await iniciarConsumidor(await conexion.createChannel(), {
    cola: COLA_PAGOS,
    manejadores: crearManejadoresPagos(casos.custodia, casos.ejecutor),
    validador,
  });

  // Reintento de compensaciones fallidas y consulta de cobros pendientes (cada 30 s por defecto)
  repetir('compensaciones', config.intervaloCompensacionesMs, async () => {
    const r = await casos.ejecutor.ejecutarPendientes();
    compensaciones.inc({ resultado: 'ejecutada' }, r.ejecutadas);
    compensaciones.inc({ resultado: 'fallida' }, r.fallidas);
  });
  repetir('cobros-pendientes', config.intervaloVerificacionMs, () =>
    casos.verificarPendientes.ejecutar(),
  );

  crearApp({
    uow,
    iniciarCobro: casos.iniciarCobro,
    confirmarPago: casos.confirmarPago,
  }).listen(config.puerto, () => {
    log('info', `svc-pagos escuchando en el puerto ${config.puerto}`, {
      pasarela: pasarela.nombre,
    });
  });
}

main().catch((err) => {
  log('error', 'svc-pagos no pudo iniciar', { error: String(err) });
  process.exit(1);
});
