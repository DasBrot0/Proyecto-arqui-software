import { Client } from '@opensearch-project/opensearch';
import amqp from 'amqplib';
import { iniciarIndexador } from './adaptadores/entrada/indexador-amqp';
import { GeneradorEmbeddingsBedrock } from './adaptadores/salida/embeddings/generador-bedrock';
import { GeneradorEmbeddingsSimulado } from './adaptadores/salida/embeddings/generador-simulado';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { IndiceMemoria } from './adaptadores/salida/memoria/indice-memoria';
import { IndiceConInterruptor } from './adaptadores/salida/opensearch/indice-con-interruptor';
import {
  IndiceOpenSearch,
  type ClienteOpenSearch,
} from './adaptadores/salida/opensearch/indice-opensearch';
import { ClienteCatalogo } from './adaptadores/salida/rest/cliente-catalogo';
import { crearApp, observarEmbeddings } from './app';
import { leerConfig } from './config';
import { Indexador } from './dominio/casos-uso';
import type { GeneradorEmbeddings, IndiceProductos } from './dominio/puertos';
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
      if ((await opensearch.asegurarIndice()) === 'sin_embedding') {
        // Índice creado con el mapeo anterior: se reconstruye en segundo plano para agregar el
        // campo knn_vector; mientras tanto la búsqueda sigue con el índice actual.
        log('warn', 'El índice no tiene el campo embedding: se reconstruye en segundo plano');
        crearIndexador(indice)
          .reconstruir()
          .then((n) => log('info', 'Índice reconstruido con embeddings', { indexados: n }))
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

  crearApp({ indice, catalogo, generador }).listen(config.puerto, () => {
    log('info', 'svc-busqueda escuchando en el puerto ' + config.puerto);
  });
}

principal().catch((err) => {
  log('error', 'No se pudo iniciar svc-busqueda', { error: String(err) });
  process.exit(1);
});
