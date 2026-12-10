import express, { type ErrorRequestHandler } from 'express';
import { CacheResultadosMemoria } from './adaptadores/salida/cache/cache-resultados';
import { GeneradorEmbeddingsSimulado } from './adaptadores/salida/embeddings/generador-simulado';
import { CatalogoMemoria, IndiceMemoria } from './adaptadores/salida/memoria/indice-memoria';
import { ESPERA_REINTENTO_MS } from './adaptadores/salida/opensearch/indice-con-interruptor';
import {
  BusquedaDegradadaError,
  NoEncontradoError,
  SolicitudInvalidaError,
} from './dominio/busqueda';
import {
  Buscador,
  Indexador,
  type NivelDegradacion,
  type ObservadorEmbeddings,
} from './dominio/casos-uso';
import type {
  BusquedaRespaldo,
  CacheResultados,
  FuenteCatalogo,
  GeneradorEmbeddings,
  IndiceProductos,
} from './dominio/puertos';
import { log } from './observabilidad/log';
import {
  busquedasDegradadas,
  embeddings,
  medirSolicitudes,
  registro,
} from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export interface Dependencias {
  indice: IndiceProductos;
  catalogo: FuenteCatalogo;
  generador: GeneradorEmbeddings;
  // Degradación en cascada (ESC-CAT-01): niveles 2 (copia en caché) y 3 (búsqueda básica)
  cacheResultados: CacheResultados;
  respaldo: BusquedaRespaldo;
}

// Métrica y log de cada búsqueda que no respondió OpenSearch
export const observarDegradacion = (nivel: NivelDegradacion, error?: unknown) => {
  busquedasDegradadas.inc({ nivel });
  if (nivel === 'sin_respaldo') {
    log('warn', 'Búsqueda sin respaldo disponible: 503', error ? { error: String(error) } : {});
  }
};

// Métrica y log de cada llamada al generador; el texto del producto o de la búsqueda no se registra
export const observarEmbeddings: ObservadorEmbeddings = (uso, resultado, error) => {
  embeddings.inc({ uso, resultado });
  if (resultado === 'error') {
    log('warn', 'Generador de embeddings no disponible: se sigue sin vector', {
      uso,
      error: String(error),
    });
  }
};

export function crearApp(deps: Partial<Dependencias> = {}) {
  const indice = deps.indice ?? new IndiceMemoria();
  const generador = deps.generador ?? new GeneradorEmbeddingsSimulado();
  const buscador = new Buscador(indice, generador, observarEmbeddings, {
    cache: deps.cacheResultados ?? new CacheResultadosMemoria(),
    respaldo: deps.respaldo,
    reintentarEn: ESPERA_REINTENTO_MS / 1000,
    observar: observarDegradacion,
  });
  const indexador = new Indexador(
    indice,
    deps.catalogo ?? new CatalogoMemoria(),
    generador,
    observarEmbeddings,
  );

  const app = express();
  app.use(express.json());
  app.use(medirSolicitudes);
  app.use(rutasSalud());

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  // Búsqueda con filtros, orden, conteos por categoría y páginas de 24 resultados.
  // `modo=hibrido` suma la similitud del embedding (ADR-CAT-10); sin `modo`, solo texto.
  app.get('/v1/busqueda', async (req, res) => {
    res.json(await buscador.buscar(req.query as Record<string, unknown>));
  });

  // Productos similares (ficha y herramienta productos_similares del asistente): hasta 10
  app.get('/v1/busqueda/productos/:productoId/similares', async (req, res) => {
    res.json({ items: await buscador.similares(req.params.productoId, req.query.limite) });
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
    if (err instanceof NoEncontradoError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof BusquedaDegradadaError) {
      // Último nivel de la cascada (ni OpenSearch, ni copia en caché, ni búsqueda básica): el
      // cliente muestra la navegación por categorías (ESC-CAT-01) y vuelve a intentar después de
      // Retry-After, que coincide con la prueba del interruptor cada 30 s.
      res.set('Retry-After', String(ESPERA_REINTENTO_MS / 1000));
      res.status(503).json({ error: 'Búsqueda temporalmente no disponible', modo: 'degradado' });
      return;
    }
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);
  return app;
}
