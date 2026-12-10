import express, { type ErrorRequestHandler } from 'express';
import {
  AlmacenArchivosMemoria,
  AlmacenCatalogoMemoria,
  CacheMemoria,
} from './adaptadores/salida/memoria/almacen-memoria';
import { SanitizadorHtml } from './adaptadores/salida/terceros/sanitizador-html';
import { rutasPreciosStock } from './api/precios-stock';
import { rutasCargas, rutasInternas, rutasProductos } from './api/rutas';
import { SaturadoError } from './dominio/busqueda-basica';
import { BusquedaBasica } from './dominio/casos-uso/busqueda-basica';
import { ProcesadorCargas } from './dominio/casos-uso/carga-masiva';
import { ConsultasCatalogo } from './dominio/casos-uso/consultas';
import { ComandosProductos } from './dominio/casos-uso/productos';
import { NoEncontradoError, ProhibidoError, SolicitudInvalidaError } from './dominio/errores';
import type { AlmacenArchivos, Cache, Sanitizador, UnidadDeTrabajo } from './dominio/puertos';
import { log } from './observabilidad/log';
import { medirSolicitudes, registro } from './observabilidad/metricas';
import { rutasSalud } from './salud/salud';

export interface Dependencias {
  uow: UnidadDeTrabajo;
  cache: Cache;
  sanitizador: Sanitizador;
  archivos: AlmacenArchivos;
  porcentajeFallas: number;
  verificarListo?: () => Promise<void>;
  // Bulkhead de la búsqueda básica de respaldo (ESC-CAT-01); por defecto 4 a la vez
  maximoBusquedasBasicas?: number;
}

// Sin argumentos arma el servicio con adaptadores en memoria (pruebas y demo sin Docker).
export function crearApp(deps: Partial<Dependencias> = {}) {
  const uow = deps.uow ?? new AlmacenCatalogoMemoria();
  const cache = deps.cache ?? new CacheMemoria();
  const sanitizador = deps.sanitizador ?? new SanitizadorHtml();
  const archivos = deps.archivos ?? new AlmacenArchivosMemoria();
  const consultas = new ConsultasCatalogo(uow, cache);
  const comandos = new ComandosProductos(uow, cache, sanitizador);
  const cargas = new ProcesadorCargas(uow, archivos, sanitizador);
  const busquedaBasica = new BusquedaBasica(uow, deps.maximoBusquedasBasicas);

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(medirSolicitudes);

  app.use(rutasSalud(deps.verificarListo));

  app.get('/metricas', async (_req, res) => {
    res.type(registro.contentType).send(await registro.metrics());
  });

  app.use('/v1/precios-stock', rutasPreciosStock(consultas, deps.porcentajeFallas ?? 0));
  app.use('/v1/cargas', rutasCargas(cargas));
  app.use('/v1/interno', rutasInternas(consultas, busquedaBasica));
  app.use('/v1', rutasProductos(consultas, comandos));

  const manejarErrores: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof SolicitudInvalidaError || err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof ProhibidoError) {
      res.status(403).json({ error: err.message });
      return;
    }
    if (err instanceof NoEncontradoError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof SaturadoError) {
      // Bulkhead lleno: se rechaza al instante y svc-busqueda pasa al último nivel (categorías)
      res.set('Retry-After', '5');
      res.status(503).json({ error: err.message });
      return;
    }
    // Log estructurado en una línea JSON para que CloudWatch Logs / Loki puedan filtrarlo
    log('error', err instanceof Error ? err.message : String(err), { ruta: req.originalUrl });
    res.status(500).json({ error: 'Error interno' });
  };
  app.use(manejarErrores);

  return app;
}
