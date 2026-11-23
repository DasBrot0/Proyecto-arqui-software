import express, { type ErrorRequestHandler } from 'express';
import { CatalogoMemoria, IndiceMemoria } from './adaptadores/salida/memoria/indice-memoria';
import { BusquedaDegradadaError, SolicitudInvalidaError } from './dominio/busqueda';
import { Buscador, Indexador } from './dominio/casos-uso';
import type { FuenteCatalogo, IndiceProductos } from './dominio/puertos';
import { log } from './observabilidad/log';
import { medirSolicitudes, registro } from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export interface Dependencias {
  indice: IndiceProductos;
  catalogo: FuenteCatalogo;
}

export function crearApp(deps: Partial<Dependencias> = {}) {
  const indice = deps.indice ?? new IndiceMemoria();
  const buscador = new Buscador(indice);
  const indexador = new Indexador(indice, deps.catalogo ?? new CatalogoMemoria());

  const app = express();
  app.use(express.json());
  app.use(medirSolicitudes);
  app.use(rutasSalud());

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  // Búsqueda con filtros, orden, conteos por categoría y páginas de 24 resultados
  app.get('/v1/busqueda', async (req, res) => {
    res.json(await buscador.buscar(req.query as Record<string, unknown>));
  });

  app.get('/v1/sugerencias', async (req, res) => {
    res.json({ sugerencias: await buscador.sugerir(req.query.q) });
  });

  // Reconstruir el índice (RF-CAT-15). Red interna; el back-office lo invoca con admin-catalogo.
  app.post('/v1/interno/reconstruccion', async (req, res) => {
    if (req.header('X-Rol') !== 'admin-catalogo') {
      res.status(403).json({ error: 'Requiere el grupo admin-catalogo' });
      return;
    }
    res.json({ indexados: await indexador.reconstruir() });
  });

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof SolicitudInvalidaError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof BusquedaDegradadaError) {
      // Modo degradado: el cliente muestra la navegación por categorías (ESC-CAT-01)
      res.status(503).json({ error: 'Búsqueda temporalmente no disponible', modo: 'degradado' });
      return;
    }
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);
  return app;
}
