import { Router } from 'express';
import { aMonto } from '../dominio/dinero';
import { NoEncontradoError } from '../dominio/errores';
import type { Cobro } from '../dominio/modelo';
import type { UnidadDeTrabajo } from '../dominio/puertos';

export type EstadoPantalla =
  'procesando' | 'en_verificacion' | 'revision_manual' | 'confirmado' | 'rechazado' | 'cancelado';

export function estadoPantalla(cobro: Cobro): EstadoPantalla {
  if (cobro.estado !== 'pendiente') return cobro.estado;
  if (cobro.revisionManualDesde) return 'revision_manual';
  return cobro.sinRespuestaEn ? 'en_verificacion' : 'procesando';
}

export function rutasEstadoPago(uow: UnidadDeTrabajo): Router {
  const router = Router();

  router.get('/pagos/pedidos/:pedidoId/estado', async (req, res) => {
    const cobro = await uow.ejecutar((tx) => tx.cobros.buscarPorPedido(req.params.pedidoId));
    if (!cobro || (cobro.compradorId && cobro.compradorId !== req.get('X-Usuario-Id'))) {
      throw new NoEncontradoError('No hay un pago para ese pedido');
    }
    res.set('Cache-Control', 'no-store').json({
      pedidoId: cobro.pedidoId,
      cobroId: cobro.id,
      estado: estadoPantalla(cobro),
      monto: aMonto(cobro.montoCentimos),
      moneda: 'PEN',
      motivoRechazo: cobro.motivoRechazo,
      creadoEn: cobro.creadoEn.toISOString(),
      actualizadoEn: cobro.actualizadoEn.toISOString(),
    });
  });

  return router;
}
