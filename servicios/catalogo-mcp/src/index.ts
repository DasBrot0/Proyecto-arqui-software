import { ClienteBusqueda, ClienteCatalogo } from './adaptadores/salida/rest/clientes-rest';
import { crearApp } from './app';
import { leerConfig } from './config';
import { log } from './observabilidad/log';

const config = leerConfig();

crearApp({
  busqueda: new ClienteBusqueda(config.busquedaUrl),
  catalogo: new ClienteCatalogo(config.catalogoUrl),
}).listen(config.puerto, () => {
  log(
    'info',
    `catalogo-mcp (MCP Streamable HTTP en /mcp) escuchando en el puerto ${config.puerto}`,
  );
});
