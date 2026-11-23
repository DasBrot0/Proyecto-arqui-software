import { Client } from '@opensearch-project/opensearch';
import amqp from 'amqplib';
import { iniciarIndexador } from './adaptadores/entrada/indexador-amqp';
import { ValidadorEventos } from './adaptadores/salida/mensajeria/validador-eventos';
import { IndiceMemoria } from './adaptadores/salida/memoria/indice-memoria';
import { IndiceConInterruptor } from './adaptadores/salida/opensearch/indice-con-interruptor';
import {
  IndiceOpenSearch,
  type ClienteOpenSearch,
} from './adaptadores/salida/opensearch/indice-opensearch';
import { ClienteCatalogo } from './adaptadores/salida/rest/cliente-catalogo';
import { crearApp } from './app';
import { leerConfig } from './config';
import { Indexador } from './dominio/casos-uso';
import type { IndiceProductos } from './dominio/puertos';
import { log } from './observabilidad/log';

async function principal() {
  const config = leerConfig();
  let indice: IndiceProductos;
  if (config.opensearchUrl) {
    const opensearch = new IndiceOpenSearch(
      new Client({ node: config.opensearchUrl }) as unknown as ClienteOpenSearch,
    );
    try {
      await opensearch.asegurarIndice();
    } catch (err) {
      // El servicio arranca igual: el interruptor responde 503 hasta que OpenSearch vuelva
      log('warn', 'OpenSearch no disponible al iniciar', { error: String(err) });
    }
    indice = new IndiceConInterruptor(opensearch);
  } else {
    log('warn', 'Sin OPENSEARCH_URL: índice en memoria (solo demo)');
    indice = new IndiceMemoria();
  }
  const catalogo = new ClienteCatalogo(config.catalogoUrl);

  if (config.rabbitmqUrl) {
    const conexion = await amqp.connect(config.rabbitmqUrl);
    await iniciarIndexador(
      await conexion.createChannel(),
      new Indexador(indice, catalogo),
      new ValidadorEventos(),
    );
  }

  crearApp({ indice, catalogo }).listen(config.puerto, () => {
    log('info', 'svc-busqueda escuchando en el puerto ' + config.puerto);
  });
}

principal().catch((err) => {
  log('error', 'No se pudo iniciar svc-busqueda', { error: String(err) });
  process.exit(1);
});
