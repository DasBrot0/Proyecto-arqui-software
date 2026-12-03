import amqp from 'amqplib';
import { ColaEstadosAmqp, consumirEstados } from './adaptadores/entrada/consumidor-estados';
import { consumirEventosPedidos } from './adaptadores/entrada/eventos-pedidos';
import { PublicadorOutbox } from './adaptadores/salida/mensajeria/publicador-outbox';
import { leerSecretos } from './api/webhooks';
import { crearApp } from './app';
import { componer } from './composicion';
import { config } from './config';
import { log } from './observabilidad/log';

async function main() {
  const { pool, validador, envios, cotizacion } = await componer();

  const conexion = await amqp.connect(config.rabbitmqUrl);
  const canalPublicacion = await conexion.createConfirmChannel();
  await new PublicadorOutbox(pool, canalPublicacion, config.intervaloOutboxMs).iniciar();
  await consumirEventosPedidos(await conexion.createChannel(), validador, envios);
  // Receptor de webhooks -> cola durable -> Consumidor de estados (ADR-LOG-02)
  const colaEstados = new ColaEstadosAmqp(await conexion.createConfirmChannel());
  await colaEstados.iniciar();
  await consumirEstados(await conexion.createChannel(), envios, config.prefetchEstados);

  // Envíos sin guía (ningún courier respondió): se reintentan periódicamente (ESC-LOG-01)
  setInterval(() => {
    envios
      .reintentarPendientes()
      .catch((err) => log('error', 'Falló el reintento de guías', { error: String(err) }));
  }, config.intervaloReintentoGuiasMs);

  crearApp({
    cotizacion,
    envios,
    secretosWebhook: leerSecretos(config.secretosWebhook),
    colaEstados,
    ventanaFirmaSegundos: config.ventanaFirmaSegundos,
  }).listen(config.puerto, () =>
    log('info', `svc-logistica escuchando en el puerto ${config.puerto}`),
  );
}

main().catch((err) => {
  log('error', 'No se pudo iniciar svc-logistica', { error: String(err) });
  process.exit(1);
});
