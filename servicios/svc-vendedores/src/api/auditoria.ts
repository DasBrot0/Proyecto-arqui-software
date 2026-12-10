import { Router } from 'express';
import type { EstadoVendedor, Vendedor } from '../dominio/modelo';
import type { UnidadDeTrabajo } from '../dominio/puertos';
import { MOTIVO_DOCUMENTO_ALTERADO } from '../dominio/vendedores';
import { analistaDe } from './usuario';

// Vista de auditoría para Operaciones (ESC-VEN-11, ADR-TAC-VEN-11, DEC-39): muestra exactamente lo
// que guarda la base (documento cifrado AES-256-GCM e índice ciego HMAC). No descifra: ningún
// endpoint devuelve el documento en claro.

const ESTADOS: EstadoVendedor[] = [
  'PENDIENTE',
  'VERIFICADO',
  'OBSERVADO',
  'RECHAZADO',
  'SUSPENDIDO',
];

function limiteDe(valor: unknown, porDefecto: number): number {
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 100) : porDefecto;
}

export function rutasAuditoria(uow: UnidadDeTrabajo): Router {
  const router = Router();

  router.get('/auditoria/vendedores', async (req, res) => {
    analistaDe(req);
    const limite = limiteDe(req.query.limite, 50);
    // ponytail: lee la tabla completa (una consulta por estado); agregar `recientes(limite)` al
    // repositorio si la tabla deja de ser de demo.
    const todos = await uow.ejecutar(async (tx) => {
      const lista: Vendedor[] = [];
      for (const e of ESTADOS) lista.push(...(await tx.vendedores.listarPorEstado(e)));
      return lista;
    });
    const porEstado = Object.fromEntries(
      ESTADOS.map((e) => [e, todos.filter((v) => v.estado === e).length]),
    ) as Record<EstadoVendedor, number>;
    const alterados = todos.filter(
      (v) => v.estado === 'OBSERVADO' && v.motivo === MOTIVO_DOCUMENTO_ALTERADO,
    ).length;
    const items = todos
      .sort((a, b) => b.creadoEn.getTime() - a.creadoEn.getTime())
      .slice(0, limite)
      .map((v) => ({
        id: v.id,
        nombre: v.nombre,
        tipoDocumento: v.tipoDocumento,
        documentoCifrado: v.documentoCifrado,
        documentoIndice: v.documentoIndice,
        categoria: v.categoria,
        estado: v.estado,
        motivo: v.motivo,
        intentosVerificacion: v.intentosVerificacion,
        proximoIntentoEn: v.proximoIntentoEn?.toISOString() ?? null,
        creadoEn: v.creadoEn.toISOString(),
        actualizadoEn: v.actualizadoEn.toISOString(),
      }));
    res
      .set('Cache-Control', 'no-store')
      .json({ items, resumen: { total: todos.length, porEstado, alterados } });
  });

  return router;
}
