import { randomUUID } from 'node:crypto';
import { crearEvento } from './eventos';
import {
  ConflictoError,
  exigirTexto,
  exigirUuid,
  NoEncontradoError,
  ReglaNegocioError,
  SolicitudInvalidaError,
} from './errores';
import type { Disputa, Resolucion } from './modelo';
import type { UnidadDeTrabajo } from './puertos';
import { PRODUCTOR } from './vendedores';

const DIA_MS = 24 * 60 * 60 * 1000;
const RESOLUCIONES: Resolucion[] = ['a_favor_comprador', 'a_favor_vendedor', 'parcial'];
const MONTO = /^\d+(\.\d{1,2})?$/;

export interface Usuario {
  id: string;
  rol: 'analista' | 'usuario';
}

// Disputas coreografiadas (Choreography): no hay orquestador. Abrir publica DisputaAbierta
// (Pagos suspende la liberación) y resolver publica DisputaResuelta (Pagos libera o reembolsa).
export class ServicioDisputas {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly diasPeriodoReclamo = 7,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  // RF-VEN-08: solo el comprador, solo un subpedido entregado y dentro del periodo de reclamo
  async abrir(compradorId: string, solicitud: Record<string, unknown>): Promise<Disputa> {
    const subpedidoId = exigirUuid(solicitud.subpedidoId, 'subpedidoId');
    const motivo = exigirTexto(solicitud.motivo, 'motivo');
    const evidencias = validarEvidencias(solicitud.evidencias);
    const ahora = this.reloj();
    return this.uow.ejecutar(async (tx) => {
      const entrega = await tx.entregas.obtener(subpedidoId);
      // Igual que en las reseñas: sin compradorId conocido no se puede abrir (falla cerrada)
      if (!entrega || !entrega.compradorId || entrega.compradorId !== compradorId) {
        throw new NoEncontradoError('Subpedido no encontrado');
      }
      const vence = entrega.entregadoEn.getTime() + this.diasPeriodoReclamo * DIA_MS;
      if (ahora.getTime() > vence) {
        throw new ReglaNegocioError('El periodo de reclamo del subpedido ya venció');
      }
      if (await tx.disputas.abiertaParaSubpedido(subpedidoId)) {
        throw new ConflictoError('Ya existe una disputa abierta para el subpedido');
      }
      const disputa: Disputa = {
        id: randomUUID(),
        subpedidoId,
        pedidoId: entrega.pedidoId,
        vendedorId: entrega.vendedorId,
        compradorId,
        motivo,
        evidencias,
        estado: 'ABIERTA',
        resolucion: null,
        montoReembolso: null,
        abiertaEn: ahora,
        resueltaEn: null,
        resueltaPor: null,
      };
      await tx.disputas.guardar(disputa);
      await tx.outbox.agregar(
        crearEvento(
          'DisputaAbierta',
          PRODUCTOR,
          {
            disputaId: disputa.id,
            subpedidoId,
            pedidoId: disputa.pedidoId,
            vendedorId: disputa.vendedorId,
            compradorId,
            motivo,
            abiertaEn: ahora.toISOString(),
          },
          disputa.pedidoId,
          ahora,
        ),
      );
      return disputa;
    });
  }

  // RF-VEN-09: la resolución y su evento se guardan juntos (outbox, ADR-TAC-VEN-07)
  // ESC-VEN-07 (interoperabilidad): contrato adaptado DisputaResuelta.v1 hacia Pagos (DEC-46).
  async resolver(
    analista: Usuario,
    disputaId: string,
    solicitud: Record<string, unknown>,
  ): Promise<Disputa> {
    const resolucion = solicitud.resolucion as Resolucion;
    if (!RESOLUCIONES.includes(resolucion)) {
      throw new SolicitudInvalidaError(`resolucion debe ser una de: ${RESOLUCIONES.join(', ')}`);
    }
    let montoReembolso: string | null = null;
    if (resolucion === 'parcial') {
      if (typeof solicitud.montoReembolso !== 'string' || !MONTO.test(solicitud.montoReembolso)) {
        throw new SolicitudInvalidaError(
          'Una resolución parcial exige montoReembolso (p. ej. "25.50")',
        );
      }
      montoReembolso = solicitud.montoReembolso;
    }
    const ahora = this.reloj();
    return this.uow.ejecutar(async (tx) => {
      const disputa = await tx.disputas.obtener(disputaId);
      if (!disputa) throw new NoEncontradoError('Disputa no encontrada');
      if (disputa.estado !== 'ABIERTA') throw new ConflictoError('La disputa ya fue resuelta');
      disputa.estado = 'RESUELTA';
      disputa.resolucion = resolucion;
      disputa.montoReembolso = montoReembolso;
      disputa.resueltaEn = ahora;
      disputa.resueltaPor = analista.id;
      await tx.disputas.guardar(disputa);
      await tx.outbox.agregar(
        crearEvento(
          'DisputaResuelta',
          PRODUCTOR,
          {
            disputaId: disputa.id,
            subpedidoId: disputa.subpedidoId,
            pedidoId: disputa.pedidoId,
            vendedorId: disputa.vendedorId,
            compradorId: disputa.compradorId,
            resolucion,
            ...(montoReembolso ? { montoReembolso } : {}),
          },
          disputa.pedidoId,
          ahora,
        ),
      );
      return disputa;
    });
  }

  async agregarMensaje(usuario: Usuario, disputaId: string, solicitud: Record<string, unknown>) {
    const texto = exigirTexto(solicitud.texto, 'texto');
    const evidenciaRef =
      solicitud.evidenciaRef === undefined
        ? null
        : exigirTexto(solicitud.evidenciaRef, 'evidenciaRef', 500);
    return this.uow.ejecutar(async (tx) => {
      const disputa = await tx.disputas.obtener(disputaId);
      verificarAcceso(disputa, usuario);
      if (disputa!.estado !== 'ABIERTA') throw new ConflictoError('La disputa ya fue resuelta');
      const mensaje = {
        id: randomUUID(),
        disputaId,
        autorId: usuario.id,
        texto,
        evidenciaRef,
        creadoEn: this.reloj(),
      };
      await tx.disputas.agregarMensaje(mensaje);
      return mensaje;
    });
  }

  async obtener(usuario: Usuario, disputaId: string) {
    return this.uow.ejecutar(async (tx) => {
      const disputa = await tx.disputas.obtener(disputaId);
      verificarAcceso(disputa, usuario);
      return { ...disputa!, mensajes: await tx.disputas.mensajes(disputaId) };
    });
  }

  async listarAbiertas() {
    return this.uow.ejecutar((tx) => tx.disputas.listarPorEstado('ABIERTA'));
  }
}

// Comprador, vendedor del subpedido o analista; para cualquier otro la disputa «no existe»
function verificarAcceso(disputa: Disputa | null, usuario: Usuario): void {
  const permitido =
    disputa &&
    (usuario.rol === 'analista' ||
      disputa.compradorId === usuario.id ||
      disputa.vendedorId === usuario.id);
  if (!permitido) throw new NoEncontradoError('Disputa no encontrada');
}

function validarEvidencias(evidencias: unknown): string[] {
  if (evidencias === undefined) return [];
  if (
    !Array.isArray(evidencias) ||
    evidencias.length > 10 ||
    evidencias.some((e) => typeof e !== 'string' || e.length === 0 || e.length > 500)
  ) {
    throw new SolicitudInvalidaError('evidencias debe ser una lista de hasta 10 referencias');
  }
  return evidencias as string[];
}
