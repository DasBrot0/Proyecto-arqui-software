import { Router, type RequestHandler } from 'express';
import { aSoles } from '../dominio/dinero';
import { log } from '../observabilidad/log';
import { NoEncontradoError, SolicitudInvalidaError } from '../dominio/errores';
import type { Pedido, Subpedido } from '../dominio/pedido';
import type { CasosUsoCarrito } from '../dominio/casos-uso/carrito';
import type { Checkout } from '../dominio/casos-uso/checkout';
import type { SagaCompra } from '../dominio/casos-uso/saga-compra';
import type { RepositorioPedidos } from '../dominio/puertos';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// El API Gateway valida el JWT de Cognito y reenvía el id del usuario en X-Usuario-Id.
export const requiereUsuario: RequestHandler = (req, res, next) => {
  const id = req.header('x-usuario-id');
  if (!id || !UUID.test(id)) {
    res.status(401).json({ error: 'Falta la identidad del usuario' });
    return;
  }
  res.locals.usuarioId = id;
  next();
};

function aRespuestaSubpedido(sp: Subpedido) {
  return {
    subpedidoId: sp.id,
    pedidoId: sp.pedidoId,
    vendedorId: sp.vendedorId,
    estado: sp.estado,
    subtotal: aSoles(sp.subtotalCentimos),
    envio: aSoles(sp.envioCentimos),
    plazoDias: sp.plazoDias,
    tarifaRespaldo: sp.tarifaRespaldo ?? false,
    items: sp.items.map((i) => ({
      productoId: i.productoId,
      cantidad: i.cantidad,
      precioUnitario: aSoles(i.precioUnitarioCentimos),
    })),
  };
}

export function aRespuestaPedido(p: Pedido) {
  return {
    pedidoId: p.id,
    estado: p.estado,
    moneda: 'PEN',
    subtotal: aSoles(p.subtotalCentimos),
    envio: aSoles(p.envioCentimos),
    total: aSoles(p.totalCentimos),
    direccionEntrega: p.direccionEntrega,
    cobroId: p.cobroId,
    creadoEn: p.creadoEn,
    subpedidos: p.subpedidos.map(aRespuestaSubpedido),
  };
}

export interface DependenciasApi {
  carrito: CasosUsoCarrito;
  checkout: Checkout;
  saga: SagaCompra;
  pedidos: RepositorioPedidos;
}

export function rutasPedidos(d: DependenciasApi): Router {
  const router = Router();
  router.use(requiereUsuario);
  router.use((req, res, next) => {
    const rolEsperado = req.path.startsWith('/vendedor/') ? 'vendedor' : 'comprador';
    if (req.header('x-rol')?.toLowerCase() !== rolEsperado) {
      res.status(403).json({ error: 'Rol no autorizado' });
      return;
    }
    next();
  });

  router.get('/carrito', async (req, res) => {
    const distrito = req.query.distrito;
    if (distrito !== undefined && (typeof distrito !== 'string' || !distrito.trim()))
      throw new SolicitudInvalidaError('Distrito inválido');
    res.json(await d.carrito.ver(res.locals.usuarioId, distrito));
  });
  router.put('/carrito', async (req, res) => {
    await d.carrito.poner(res.locals.usuarioId, req.body?.productoId, req.body?.cantidad);
    res.status(204).end();
  });
  router.put('/carrito/items/:productoId', async (req, res) => {
    await d.carrito.poner(res.locals.usuarioId, req.params.productoId, req.body?.cantidad);
    res.status(204).end();
  });
  router.delete('/carrito/items/:productoId', async (req, res) => {
    await d.carrito.quitar(res.locals.usuarioId, req.params.productoId);
    res.status(204).end();
  });
  router.post('/carrito/deshacer', async (req, res) => {
    await d.carrito.deshacer(res.locals.usuarioId, req.body?.productoId);
    res.status(204).end();
  });
  router.delete('/carrito', async (_req, res) => {
    await d.carrito.vaciar(res.locals.usuarioId);
    res.status(204).end();
  });

  router.post('/pedidos', async (req, res) => {
    const resultado = await d.checkout.ejecutar({
      compradorId: res.locals.usuarioId,
      idempotencyKey: req.header('idempotency-key') ?? '',
      direccionEntrega: req.body?.direccionEntrega,
      contacto: req.body?.contacto ?? {},
      items: req.body?.items,
    });
    if (resultado.preparacionMs !== undefined)
      res.setHeader(
        'Server-Timing',
        'checkout_preparacion;dur=' + resultado.preparacionMs.toFixed(2),
      );
    res.status(resultado.repetido ? 200 : 201).json({
      pedido: aRespuestaPedido(resultado.pedido),
      cobro: resultado.cobro,
    });
  });

  router.get('/pedidos', async (_req, res) => {
    const pedidos = await d.pedidos.listarPorComprador(res.locals.usuarioId);
    res.json({ items: pedidos.map(aRespuestaPedido) });
  });
  router.get('/pedidos/:id', async (req, res) => {
    const pedido = UUID.test(req.params.id) ? await d.pedidos.obtener(req.params.id) : null;
    if (!pedido || pedido.compradorId !== res.locals.usuarioId) {
      log('warn', 'acceso_denegado', { usuarioId: res.locals.usuarioId, pedidoId: req.params.id });
      throw new NoEncontradoError('Pedido no encontrado');
    }
    res.json(aRespuestaPedido(pedido));
  });
  router.post('/pedidos/:id/cancelacion', async (req, res) => {
    if (!UUID.test(req.params.id)) throw new NoEncontradoError('Pedido no encontrado');
    await d.saga.cancelarPorComprador(res.locals.usuarioId, req.params.id);
    res.status(202).json({ estado: 'cancelado' });
  });

  router.get('/vendedor/subpedidos', async (_req, res) => {
    const subs = await d.pedidos.listarSubpedidosDeVendedor(res.locals.usuarioId);
    res.json({ items: subs.map(aRespuestaSubpedido) });
  });
  router.post('/vendedor/subpedidos/:id/listo', async (req, res) => {
    if (!UUID.test(req.params.id)) throw new NoEncontradoError('Subpedido no encontrado');
    await d.saga.marcarListo(res.locals.usuarioId, req.params.id);
    res.status(202).json({ estado: 'enviado' });
  });

  return router;
}

// API interna (solo red privada, sin API Gateway): contacto del comprador para svc-notificaciones
export function rutasInternas(pedidos: RepositorioPedidos): Router {
  const router = Router();
  router.get('/pedidos/:id/contacto', async (req, res) => {
    if (!UUID.test(req.params.id)) throw new SolicitudInvalidaError('pedidoId inválido');
    const pedido = await pedidos.obtener(req.params.id);
    if (!pedido) throw new NoEncontradoError('Pedido no encontrado');
    res.json({
      pedidoId: pedido.id,
      compradorId: pedido.compradorId,
      correo: pedido.contacto.correo,
      telefono: pedido.contacto.telefono,
    });
  });
  return router;
}
