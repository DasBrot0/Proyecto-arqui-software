import { Router } from 'express';
import type { IniciarCobro } from '../dominio/casos-uso/cobros';
import { aMonto } from '../dominio/dinero';
import { NoEncontradoError } from '../dominio/errores';
import type { EstadoCompensacion } from '../dominio/modelo';
import type { UnidadDeTrabajo } from '../dominio/puertos';

// API de pagos (contratos/apis/cobros.v1.yaml). POST /v1/cobros solo lo invoca svc-pedidos.
export function rutasCobros(iniciar: IniciarCobro, uow: UnidadDeTrabajo): Router {
  const router = Router();

  router.post('/cobros', async (req, res) => {
    const { cobro, nuevo } = await iniciar.ejecutar(req.get('Idempotency-Key'), req.body);
    res.status(nuevo ? 201 : 200).json({
      cobroId: cobro.id,
      estado: cobro.estado,
      ...(cobro.urlPago ? { urlPago: cobro.urlPago } : {}),
    });
  });

  router.get('/cobros/:id', async (req, res) => {
    const cobro = await uow.ejecutar((tx) => tx.cobros.buscarPorId(req.params.id));
    if (!cobro) throw new NoEncontradoError('Cobro no encontrado');
    res.json({
      cobroId: cobro.id,
      pedidoId: cobro.pedidoId,
      estado: cobro.estado,
      monto: aMonto(cobro.montoCentimos),
      moneda: 'PEN',
    });
  });

  // Estado de la custodia de un subpedido (back-office y soporte)
  router.get('/retenciones/:subpedidoId', async (req, res) => {
    const r = await uow.ejecutar((tx) => tx.retenciones.porSubpedido(req.params.subpedidoId));
    if (!r) throw new NoEncontradoError('Retención no encontrada');
    res.json({
      subpedidoId: r.subpedidoId,
      vendedorId: r.vendedorId,
      estado: r.estado,
      monto: aMonto(r.montoCentimos),
      montoReembolsado: aMonto(r.montoReembolsadoCentimos),
      reclamoHasta: r.reclamoHasta?.toISOString() ?? null,
    });
  });

  // Seguimiento de la transacción compensatoria (back-office)
  router.get('/compensaciones', async (req, res) => {
    const estado = req.query.estado as EstadoCompensacion | undefined;
    const lista = await uow.ejecutar((tx) => tx.compensaciones.listar(estado));
    res.json({
      items: lista.map((c) => ({
        id: c.id,
        subpedidoId: c.subpedidoId,
        motivo: c.motivo,
        monto: aMonto(c.montoCentimos),
        estado: c.estado,
        intentos: c.intentos,
        ajusteLiquidacion: c.ajusteLiquidacion,
        ultimoError: c.ultimoError,
      })),
    });
  });

  return router;
}
