import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type ErrorRequestHandler } from 'express';
import { crearServidorMcp } from './api/servidor-mcp';
import { HerramientasCatalogo } from './dominio/herramientas';
import type { BusquedaProductos, CatalogoPublico } from './dominio/puertos';
import { log } from './observabilidad/log';
import { medirSolicitudes, registro } from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export interface Dependencias {
  busqueda: BusquedaProductos;
  catalogo: CatalogoPublico;
}

const metodoNoPermitido = {
  jsonrpc: '2.0',
  error: { code: -32000, message: 'Método no permitido: el servidor MCP no guarda sesiones' },
  id: null,
};

// Servidor MCP con transporte Streamable HTTP en /mcp (puerto 9200, solo red interna).
// Modo sin estado: cada POST crea su servidor y su transporte, así cualquiera de las tareas detrás
// del ALB interno puede atender cualquier llamada sin sesiones pegajosas. El X-Correlation-Id
// (consultaId del asistente) se propaga a svc-busqueda y svc-catalogo.
export function crearApp(deps: Dependencias) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(medirSolicitudes);
  app.use(rutasSalud());

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  app.post('/mcp', async (req, res) => {
    const correlationId = req.header('X-Correlation-Id') ?? randomUUID();
    const servidor = crearServidorMcp(
      new HerramientasCatalogo(deps.busqueda, deps.catalogo, correlationId),
    );
    const transporte = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transporte.close();
      void servidor.close();
    });
    await servidor.connect(transporte);
    await transporte.handleRequest(req, res, req.body);
  });

  app.get('/mcp', (_req, res) => {
    res.status(405).json(metodoNoPermitido);
  });
  app.delete('/mcp', (_req, res) => {
    res.status(405).json(metodoNoPermitido);
  });

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    if (res.headersSent) return;
    res.status(500).json({
      jsonrpc: '2.0',
      error: { code: -32603, message: 'Error interno' },
      id: null,
    });
  };
  app.use(manejarErrores);
  return app;
}
