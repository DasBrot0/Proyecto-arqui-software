import Redis from 'ioredis';
import { ClienteMcpCatalogo } from './adaptadores/salida/mcp/cliente-mcp';
import { ModeloBedrock } from './adaptadores/salida/modelo/modelo-bedrock';
import { ModeloSimulado } from './adaptadores/salida/modelo/modelo-simulado';
import { LimitadorMemoria, LimitadorRedis } from './adaptadores/salida/redis/limitador-redis';
import { ClienteCatalogoVigente } from './adaptadores/salida/rest/catalogo-vigente';
import { crearApp } from './app';
import { leerConfig } from './config';
import type { LimitadorConsultas } from './dominio/puertos';
import { log } from './observabilidad/log';
import { limitadorFallas } from './observabilidad/metricas';

const config = leerConfig();

let limitador: LimitadorConsultas;
if (config.redisUrl) {
  // Sin cola offline y con timeout corto: si Redis no está, el comando falla rápido y se deja pasar
  const redis = new Redis(config.redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 200,
  });
  redis.on('error', (err) => log('warn', 'Redis con error', { error: String(err) }));
  limitador = new LimitadorRedis(redis, undefined, () => limitadorFallas.inc());
} else {
  log('warn', 'Sin REDIS_URL: límite por usuario en memoria (solo local)');
  limitador = new LimitadorMemoria();
}

crearApp({
  modelo:
    config.modeloLenguaje === 'bedrock'
      ? new ModeloBedrock(config.bedrockModeloId)
      : new ModeloSimulado(),
  herramientas: new ClienteMcpCatalogo(config.catalogoMcpUrl),
  catalogo: new ClienteCatalogoVigente(config.catalogoUrl),
  limitador,
  habilitado: () => config.habilitado,
}).listen(config.puerto, () => {
  log('info', `svc-asistente escuchando en el puerto ${config.puerto}`, {
    modelo: config.modeloLenguaje,
    habilitado: config.habilitado,
  });
});
