import { Router, type RequestHandler } from 'express';
import { aMonto } from '../dominio/dinero';
import { AccesoDenegadoError } from '../dominio/errores';
import type { UnidadDeTrabajo } from '../dominio/puertos';
import { estadoPantalla } from './estado-pago';

const ROLES_OPERACIONES = new Set(['operaciones', 'analista']);

const soloOperaciones: RequestHandler = (req, _res, next) => {
  if (!ROLES_OPERACIONES.has(req.get('X-Rol') ?? '')) {
    next(new AccesoDenegadoError('Solo Operaciones puede ver este panel'));
    return;
  }
  next();
};

function limiteDe(valor: unknown, porDefecto: number): number {
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 100) : porDefecto;
}

export function rutasOperaciones(uow: UnidadDeTrabajo): Router {
  const router = Router();
  router.use('/operaciones', soloOperaciones);

  router.get('/operaciones/cobros', async (req, res) => {
    const cobros = await uow.ejecutar((tx) => tx.cobros.recientes(limiteDe(req.query.limite, 20)));
    res.set('Cache-Control', 'no-store').json({
      items: cobros.map((c) => ({
        cobroId: c.id,
        pedidoId: c.pedidoId,
        estado: c.estado,
        estadoPantalla: estadoPantalla(c),
        monto: aMonto(c.montoCentimos),
        referenciaPasarela: c.referenciaPasarela,
        cargosEnviados: c.cargosEnviados,
        consultasEstado: c.consultasEstado,
        sinRespuestaEn: c.sinRespuestaEn?.toISOString() ?? null,
        revisionManualDesde: c.revisionManualDesde?.toISOString() ?? null,
        motivoRechazo: c.motivoRechazo,
        creadoEn: c.creadoEn.toISOString(),
        confirmadoEn: c.confirmadoEn?.toISOString() ?? null,
      })),
    });
  });

  router.get('/operaciones/webhooks-rechazados', async (req, res) => {
    const limite = limiteDe(req.query.limite, 30);
    const [items, totales] = await uow.ejecutar(async (tx) => [
      await tx.webhooksRechazados.recientes(limite),
      await tx.webhooksRechazados.totalesPorMotivo(),
    ]);
    res.set('Cache-Control', 'no-store').json({
      totales: { ...totales, total: totales.firma_invalida + totales.fuera_de_ventana },
      items: items.map((w) => ({
        motivo: w.motivo,
        origen: w.origen,
        referenciaDeclarada: w.referenciaDeclarada,
        recibidoEn: w.recibidoEn.toISOString(),
      })),
    });
  });

  return router;
}
