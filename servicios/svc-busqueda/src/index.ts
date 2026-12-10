import { Client } from '@opensearch-project/opensearch';
import amqp from 'amqplib';
import Redis from 'ioredis';
import { iniciarIndexador } from './adaptadores/entrada/indexador-amqp';
import {
  CacheResultadosMemoria,
  CacheResultadosRedis,
} from './adaptadores/salida/cache/cache-resultados';
import { GeneradorEmbeddingsBedrock } from './adaptadores/salida/embeddings/generador-bedrock';
import { GeneradorEmbeddingsSimulado } from './adaptadores/salida/embeddings/generador-simulado';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { IndiceMemoria } from './adaptadores/salida/memoria/indice-memoria';
import { IndiceConInterruptor } from './adaptadores/salida/opensearch/indice-con-interruptor';
import {
  IndiceOpenSearch,
  type ClienteOpenSearch,
} from './adaptadores/salida/opensearch/indice-opensearch';
import { ClienteBusquedaBasica } from './adaptadores/salida/rest/cliente-busqueda-basica';
import { ClienteCatalogo } from './adaptadores/salida/rest/cliente-catalogo';
import { crearApp, observarEmbeddings } from './app';
import { leerConfig } from './config';
import { Indexador } from './dominio/casos-uso';
import type { CacheResultados, GeneradorEmbeddings, IndiceProductos } from './dominio/puertos';
import { log } from './observabilidad/log';

async function principal() {
  const config = leerConfig();
  const generador: GeneradorEmbeddings =
    config.generadorEmbeddings === 'bedrock'
      ? new GeneradorEmbeddingsBedrock(config.bedrockEmbeddingsModeloId)
      : new GeneradorEmbeddingsSimulado();
  log('info', `Generador de embeddings: ${config.generadorEmbeddings}`);
  const catalogo = new ClienteCatalogo(config.catalogoUrl);
  const crearIndexador = (i: IndiceProductos) =>
    new Indexador(i, catalogo, generador, observarEmbeddings);

  let indice: IndiceProductos;
  if (config.opensearchUrl) {
    const opensearch = new IndiceOpenSearch(
      new Client({ node: config.opensearchUrl }) as unknown as ClienteOpenSearch,
    );
    indice = new IndiceConInterruptor(opensearch);
    try {
      if ((await opensearch.asegurarIndice()) === 'desactualizado') {
        // Índice creado con un mapeo anterior (sin embedding o sin los analizadores de la búsqueda
        // tolerante): se reconstruye en segundo plano; mientras tanto la búsqueda sigue con el
        // índice actual y el alias cambia al terminar.
        log('warn', 'El índice tiene un mapeo anterior: se reconstruye en segundo plano');
        crearIndexador(indice)
          .reconstruir()
          .then((n) => log('info', 'Índice reconstruido con el mapeo vigente', { indexados: n }))
          .catch((err) => log('error', 'Falló la reconstrucción', { error: String(err) }));
      }
    } catch (err) {
      // El servicio arranca igual: el interruptor responde 503 hasta que OpenSearch vuelva
      log('warn', 'OpenSearch no disponible al iniciar', { error: String(err) });
    }
  } else {
    log('warn', 'Sin OPENSEARCH_URL: índice en memoria (solo demo)');
    indice = new IndiceMemoria();
  }

  if (config.rabbitmqUrl) {
    const conexion = await amqp.connect(config.rabbitmqUrl);
    await iniciarIndexador(
      await conexion.createChannel(),
      crearIndexador(indice),
      new ValidadorEventos(),
    );
  }

  // Degradación en cascada (ESC-CAT-01; docs/busqueda/README.md): nivel 2, copia del resultado en
  // Redis (en memoria sin REDIS_URL); nivel 3, búsqueda básica en svc-catalogo.
  let cacheResultados: CacheResultados;
  if (config.redisUrl) {
    const redis = new Redis(config.redisUrl, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 1000,
    });
    redis.on('error', (err) => log('warn', 'Redis no disponible', { error: String(err) }));
    cacheResultados = new CacheResultadosRedis(redis);
  } else {
    log('warn', 'Sin REDIS_URL: copia de resultados en memoria (solo demo)');
    cacheResultados = new CacheResultadosMemoria();
  }
  const respaldo = new ClienteBusquedaBasica(config.catalogoUrl);

  crearApp({ indice, catalogo, generador, cacheResultados, respaldo }).listen(config.puerto, () => {
    log('info', 'svc-busqueda escuchando en el puerto ' + config.puerto);
  });
}

principal().catch((err) => {
  log('error', 'No se pudo iniciar svc-busqueda', { error: String(err) });
  process.exit(1);
});
