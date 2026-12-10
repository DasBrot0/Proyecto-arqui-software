import { Router, type Request } from 'express';
import type { ProcesadorCargas } from '../dominio/casos-uso/carga-masiva';
import type { ConsultasCatalogo } from '../dominio/casos-uso/consultas';
import type { ComandosProductos } from '../dominio/casos-uso/productos';
import { validarUuid } from '../dominio/casos-uso/productos';
import { SaturadoError } from '../dominio/busqueda-basica';
import type { BusquedaBasica } from '../dominio/casos-uso/busqueda-basica';
import { NoEncontradoError, ProhibidoError } from '../dominio/errores';
import { busquedasBasicas } from '../observabilidad/metricas';

// El API Gateway valida el JWT de Cognito y reenvía el usuario en X-Usuario-Id y sus grupos en
// X-Rol (decisión de implementación para el entorno local).
export function usuario(req: Request): string {
  const id = req.header('X-Usuario-Id');
  if (!id) throw new ProhibidoError('Falta X-Usuario-Id');
  return validarUuid(id, 'X-Usuario-Id');
}

function exigirAdmin(req: Request): void {
  if (req.header('X-Rol') !== 'admin-catalogo') {
    throw new ProhibidoError('Requiere el grupo admin-catalogo');
  }
}

const correlacion = (req: Request) => req.header('X-Correlation-Id') ?? undefined;

export function rutasProductos(consultas: ConsultasCatalogo, comandos: ComandosProductos): Router {
  const router = Router();

  // Ficha de producto con Cache-Aside (cat:producto:{id}, TTL 60 s)
  router.get('/productos/:id', async (req, res) => {
    const id = req.params.id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NoEncontradoError('Producto no encontrado');
    res.json(await consultas.ficha(id));
  });

  router.post('/productos', async (req, res) => {
    const producto = await comandos.publicar(usuario(req), req.body ?? {}, correlacion(req));
    res.status(201).json({ productoId: producto.id, estadoModeracion: producto.estadoModeracion });
  });

  router.patch('/productos/:id', async (req, res) => {
    const producto = await comandos.actualizar(
      usuario(req),
      req.params.id,
      req.body ?? {},
      correlacion(req),
    );
    res.json({ productoId: producto.id, version: producto.version });
  });

  // Mis publicaciones (RF-CAT-16)
  router.get('/vendedor/productos', async (req, res) => {
    res.json({ items: await consultas.misPublicaciones(usuario(req)) });
  });

  // Árbol de categorías con Cache-Aside (cat:categorias, TTL 600 s)
  router.get('/categorias', async (_req, res) => {
    res.json({ categorias: await consultas.categorias() });
  });

  // Productos visibles de una categoría (navegación sin el motor de búsqueda, ESC-CAT-01)
  router.get('/categorias/:id/productos', async (req, res) => {
    res.json({ items: await consultas.productosDeCategoria(req.params.id, req.query.pagina) });
  });

  router.post('/categorias', async (req, res) => {
    exigirAdmin(req);
    res.status(201).json(await comandos.guardarCategoria(req.body ?? {}));
  });

  router.put('/categorias/:id', async (req, res) => {
    exigirAdmin(req);
    res.json(await comandos.guardarCategoria({ ...(req.body ?? {}), id: req.params.id }));
  });

  return router;
}

export function rutasCargas(procesador: ProcesadorCargas): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const carga = await procesador.registrar(usuario(req), req.body?.nombre, req.body?.contenido);
    res.status(202).json({ cargaId: carga.id, estado: carga.estado });
  });

  // El cliente consulta el progreso cada 3 s (RF-CAT-14)
  router.get('/:id', async (req, res) => {
    const c = await procesador.consultar(usuario(req), req.params.id);
    res.json({
      cargaId: c.id,
      estado: c.estado,
      filasLeidas: c.filasLeidas,
      filasValidas: c.filasValidas,
      filasRechazadas: c.filasRechazadas,
      errores: c.errores,
    });
  });

  router.post('/:id/cancelacion', async (req, res) => {
    await procesador.cancelar(usuario(req), req.params.id);
    res.status(202).json({ cargaId: req.params.id, cancelacion: 'solicitada' });
  });

  return router;
}

// API interna para svc-busqueda (solo red interna, no pasa por el API Gateway)
export function rutasInternas(
  consultas: ConsultasCatalogo,
  busquedaBasica: BusquedaBasica,
): Router {
  const router = Router();

  // Búsqueda básica de respaldo (ESC-CAT-01, degradación en cascada): la usa svc-busqueda cuando
  // OpenSearch no responde. 503 con Retry-After si ya hay demasiadas búsquedas en curso (bulkhead).
  router.get('/busqueda-basica', async (req, res) => {
    try {
      res.json(await busquedaBasica.buscar(req.query as Record<string, unknown>));
      busquedasBasicas.inc({ resultado: 'ok' });
    } catch (err) {
      busquedasBasicas.inc({ resultado: err instanceof SaturadoError ? 'saturada' : 'error' });
      throw err;
    }
  });

  router.get('/productos', async (req, res) => {
    const ids =
      typeof req.query.ids === 'string'
        ? req.query.ids.split(',').map((id) => validarUuid(id, 'ids'))
        : undefined;
    res.json({
      items: await consultas.exportar({
        ids,
        pagina: Number(req.query.pagina ?? 1) || 1,
        tamano: Number(req.query.tamano ?? 1000) || 1000,
      }),
    });
  });
  return router;
}
