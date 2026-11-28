import amqp from 'amqplib';
import Redis from 'ioredis';
import { iniciarConsumidorAvisos } from './adaptadores/entrada/consumidor-avisos';
import { CanalApiGateway } from './adaptadores/salida/canal/canal-apigateway';
import { CanalLocal } from './adaptadores/salida/canal/canal-local';
import { VerificadorCognito, VerificadorLocal } from './adaptadores/salida/identidad/verificadores';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { RegistroConexionesMemoria } from './adaptadores/salida/memoria/registro-memoria';
import { RegistroConexionesRedis } from './adaptadores/salida/redis/registro-redis';
import { crearApp } from './app';
import { leerConfig } from './config';
import { AvisosTiempoReal } from './dominio/avisos';
import type { RegistroConexiones } from './dominio/puertos';
import { log } from './observabilidad/log';

async function principal() {
  const config = leerConfig();

  let registro: RegistroConexiones;
  let verificarListo: (() => Promise<void>) | undefined;
  if (config.redisUrl) {
    const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
    redis.on('error', (err) => log('warn', 'Redis con error', { error: String(err) }));
    registro = new RegistroConexionesRedis(redis);
    verificarListo = async () => {
      await redis.ping();
    };
  } else {
    log('warn', 'Sin REDIS_URL: registro de conexiones en memoria (solo local)');
    registro = new RegistroConexionesMemoria();
  }

  const identidad =
    config.cognitoUserPoolId && config.cognitoClientId
      ? new VerificadorCognito(config.cognitoUserPoolId, config.cognitoClientId)
      : new VerificadorLocal();

  const canalLocal = config.canal === 'local' ? new CanalLocal() : undefined;
  const canal = canalLocal ?? new CanalApiGateway(config.apigwEndpointConexiones!);
  const avisos = new AvisosTiempoReal(registro, canal, identidad, (err) =>
    log('warn', 'No se pudo enviar un aviso a una conexión', { error: String(err) }),
  );

  if (config.rabbitmqUrl) {
    const conexion = await amqp.connect(config.rabbitmqUrl);
    await iniciarConsumidorAvisos(await conexion.createChannel(), avisos, new ValidadorEventos());
  }

  if (canalLocal) {
    await canalLocal.iniciar(config.puertoWsLocal, avisos);
    log('info', `Servidor WebSocket local en el puerto ${config.puertoWsLocal}`);
  }

  crearApp(avisos, verificarListo).listen(config.puerto, () => {
    log('info', `svc-tiempo-real escuchando en el puerto ${config.puerto}`, {
      canal: config.canal,
      identidad: identidad instanceof VerificadorCognito ? 'cognito' : 'local',
    });
  });
}

principal().catch((err) => {
  log('error', 'No se pudo iniciar svc-tiempo-real', { error: String(err) });
  process.exit(1);
});
