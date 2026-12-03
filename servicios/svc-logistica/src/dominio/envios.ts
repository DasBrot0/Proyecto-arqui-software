import { randomUUID } from 'node:crypto';
import { crearEvento, type EventoDominio } from './eventos';
import { NoEncontradoError, ReglaNegocioError, SolicitudInvalidaError } from './errores';
import {
  ESTADOS,
  normalizarDistrito,
  type Envio,
  type EstadoComun,
  type Evidencia,
  type ModoIntegracion,
} from './modelo';
import type { CifradorCampos, Courier, TxLogistica, UnidadDeTrabajo } from './puertos';

export const PRODUCTOR = 'svc-logistica';
const ANULABLES: EstadoComun[] = ['CREADO', 'GUIA_GENERADA'];
const TIPOS_EVIDENCIA = ['foto', 'firma', 'codigo'];

interface DatosSubpedidoCreado {
  subpedidoId: string;
  pedidoId: string;
  vendedorId: string;
  compradorId?: string;
  direccionEntrega: { distrito: string; direccion: string };
  items: { productoId: string; cantidad: number }[];
}

export interface EstadoNormalizado {
  courierId: string;
  guia: string;
  estado: EstadoComun;
  estadoOriginal: string | null;
  fecha: Date;
  evidencia?: Evidencia;
}

export type ResultadoEstado = 'aplicado' | 'ignorado';

export interface Log {
  (nivel: 'info' | 'warn' | 'error', mensaje: string, extra?: Record<string, unknown>): void;
}

export class ServicioEnvios {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly courier: Courier,
    private readonly cifrador: CifradorCampos,
    private readonly log: Log = () => undefined,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  // Consumidor de SubpedidoCreado (RF-LOG-03): registra el envío una sola vez y luego pide la guía
  // fuera de la transacción, para no mantenerla abierta mientras responde el courier.
  async alCrearSubpedido(evento: EventoDominio): Promise<Envio | null> {
    const datos = evento.datos as unknown as DatosSubpedidoCreado;
    const ahora = this.reloj();
    const envio = await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return null;
      if (await tx.envios.obtenerPorSubpedido(datos.subpedidoId)) return null;
      const nuevo: Envio = {
        id: randomUUID(),
        subpedidoId: datos.subpedidoId,
        pedidoId: datos.pedidoId,
        vendedorId: datos.vendedorId,
        compradorId: datos.compradorId ?? null,
        courierId: null,
        guia: null,
        estado: 'CREADO',
        distritoDestino: normalizarDistrito(datos.direccionEntrega.distrito),
        direccionCifrada: this.cifrador.cifrar(datos.direccionEntrega.direccion),
        unidades: datos.items.reduce((s, i) => s + i.cantidad, 0),
        estadoActualizadoEn: ahora,
        entregadoEn: null,
      };
      await tx.envios.guardar(nuevo);
      await tx.envios.agregarHistorial({
        envioId: nuevo.id,
        estado: 'CREADO',
        estadoOriginal: null,
        fechaCourier: ahora,
        recibidoEn: ahora,
      });
      return nuevo;
    });
    if (!envio) return null;
    return this.asignar(envio);
  }

  // Reconfiguración de ADR-TAC-LOG-01 (DEC-31): reasignar a otro courier con cobertura.
  // Asignación (ESC-LOG-01): prueba los couriers con cobertura de menor a mayor costo; si uno
  // no responde (o su interruptor está abierto) pasa al siguiente. Si ninguno responde, el envío
  // queda CREADO y la tarea de reintento lo vuelve a intentar.
  async asignar(envio: Envio): Promise<Envio> {
    const candidatos = await this.uow.ejecutar((tx) =>
      tx.couriers.candidatos(envio.distritoDestino),
    );
    for (const { courier } of candidatos) {
      try {
        const guia = await this.courier.generarGuia(courier, envio);
        return await this.uow.ejecutar(async (tx) => {
          const actual = (await tx.envios.obtenerPorSubpedido(envio.subpedidoId))!;
          if (actual.estado !== 'CREADO') return actual; // anulado mientras tanto
          actual.courierId = courier.id;
          actual.guia = guia;
          await this.cambiarEstado(tx, actual, 'GUIA_GENERADA', null, this.reloj());
          return actual;
        });
      } catch (err) {
        this.log('warn', 'El courier no generó la guía; se intenta con el siguiente', {
          courier: courier.id,
          subpedidoId: envio.subpedidoId,
          error: String(err),
        });
      }
    }
    this.log('error', 'Ningún courier generó la guía; queda pendiente de reintento', {
      subpedidoId: envio.subpedidoId,
    });
    return envio;
  }

  async reintentarPendientes(limite = 20): Promise<number> {
    const pendientes = await this.uow.ejecutar((tx) => tx.envios.pendientesDeGuia(limite));
    let asignados = 0;
    for (const envio of pendientes) {
      if ((await this.asignar(envio)).estado === 'GUIA_GENERADA') asignados++;
    }
    return asignados;
  }

  // Compensación de la saga (RF-LOG-10): PedidoCancelado anula los envíos aún no recogidos.
  async alCancelarPedido(evento: EventoDominio): Promise<Envio[]> {
    const { pedidoId } = evento.datos as { pedidoId: string };
    const ahora = this.reloj();
    const anulados = await this.uow.ejecutar(async (tx) => {
      if (!(await tx.eventos.registrar(evento.eventId, evento.tipo))) return [];
      const resultado: Envio[] = [];
      for (const envio of await tx.envios.listarPorPedido(pedidoId)) {
        if (!ANULABLES.includes(envio.estado)) {
          this.log('warn', 'Envío ya recogido: requiere devolución manual', {
            subpedidoId: envio.subpedidoId,
            estado: envio.estado,
          });
          continue;
        }
        await this.cambiarEstado(tx, envio, 'ANULADO', null, ahora);
        resultado.push(envio);
      }
      return resultado;
    });
    // Se avisa al courier después de confirmar; si falla, la guía vence sin recojo
    for (const envio of anulados) {
      if (!envio.courierId || !envio.guia) continue;
      try {
        const courier = await this.uow.ejecutar((tx) => tx.couriers.obtener(envio.courierId!));
        if (courier) await this.courier.anularGuia(courier, envio.guia);
      } catch (err) {
        this.log('warn', 'No se pudo anular la guía en el courier', {
          guia: envio.guia,
          error: String(err),
        });
      }
    }
    return anulados;
  }

  // Traduce el estado del courier al modelo común con la tabla de equivalencias (ADR-LOG-03)
  async traducir(courierId: string, estadoExterno: string): Promise<EstadoComun> {
    const equivalencias = await this.uow.ejecutar((tx) => tx.couriers.equivalencias(courierId));
    const estado = equivalencias.get(estadoExterno.trim().toUpperCase());
    if (!estado) {
      throw new ReglaNegocioError(`Estado sin equivalencia para ${courierId}: ${estadoExterno}`);
    }
    return estado;
  }

  // Consumidor de estados (RF-LOG-06, ADR-LOG-02): procesa una notificación de webhook ya validada
  // y encolada. El adaptador del courier lee su JSON (ADR-TAC-LOG-07) y la tabla de equivalencias
  // traduce el estado al modelo común. Con idNotificacion, un reenvío del mismo mensaje se ignora.
  async registrarEstadoWebhook(
    courierId: string,
    cuerpo: Record<string, unknown>,
    idNotificacion?: string,
  ) {
    const courier = await this.uow.ejecutar((tx) => tx.couriers.obtener(courierId));
    if (!courier) throw new NoEncontradoError('Courier no encontrado');
    if (courier.modoIntegracion !== 'API') {
      throw new ReglaNegocioError(
        'El courier está integrado por archivo; su webhook no está activo',
      );
    }
    const notificacion = this.courier.parsearWebhook(courier, cuerpo);
    return this.aplicarEstado(
      {
        courierId,
        guia: notificacion.guia,
        estado: await this.traducir(courierId, notificacion.estadoExterno),
        estadoOriginal: notificacion.estadoExterno,
        fecha: notificacion.fecha,
        evidencia: notificacion.evidencia,
      },
      idNotificacion,
    );
  }

  // Mismo caso de uso para webhooks e importador: estado + historial + outbox en una transacción.
  // Al llegar a ENTREGADO con evidencia se escribe EntregaConfirmada (ADR-LOG-02).
  // ESC-LOG-08: estado, historial y outbox en la misma transacción (DEC-30, ADR-TAC-LOG-08).
  async aplicarEstado(
    entrada: EstadoNormalizado,
    idNotificacion?: string,
  ): Promise<ResultadoEstado> {
    return this.uow.ejecutar(async (tx) => {
      // Misma notificación recibida dos veces (reintento del courier o de la cola): sin efectos
      if (idNotificacion && !(await tx.eventos.registrar(idNotificacion, 'EstadoCourier'))) {
        return 'ignorado';
      }
      const envio = await tx.envios.obtenerPorGuia(entrada.courierId, entrada.guia);
      if (!envio) throw new NoEncontradoError(`Guía no encontrada: ${entrada.guia}`);
      if (!(await tx.couriers.transicionPermitida(envio.estado, entrada.estado))) {
        // Duplicado o estado tardío: se ignora sin efectos (no retrocede ni publica dos veces)
        return 'ignorado';
      }
      if (entrada.estado === 'ENTREGADO' && !entrada.evidencia) {
        throw new ReglaNegocioError('La entrega exige evidencia (foto, firma o código)');
      }
      await this.cambiarEstado(tx, envio, entrada.estado, entrada.estadoOriginal, entrada.fecha);
      if (entrada.estado === 'ENTREGADO') {
        envio.entregadoEn = entrada.fecha;
        await tx.envios.guardar(envio);
        await tx.outbox.agregar(
          crearEvento(
            'EntregaConfirmada',
            PRODUCTOR,
            {
              subpedidoId: envio.subpedidoId,
              pedidoId: envio.pedidoId,
              vendedorId: envio.vendedorId,
              ...(envio.compradorId ? { compradorId: envio.compradorId } : {}),
              entregadoEn: entrada.fecha.toISOString(),
              evidencia: entrada.evidencia!,
            },
            envio.pedidoId,
            this.reloj(),
          ),
        );
      }
      return 'aplicado';
    });
  }

  // RF-LOG-08: último estado conocido; solo comprador, vendedor o coordinador (ESC-LOG-02, 06)
  async seguimiento(usuario: { id: string; rol: string }, subpedidoId: string) {
    return this.uow.ejecutar(async (tx) => {
      const envio = await tx.envios.obtenerPorSubpedido(subpedidoId);
      const permitido =
        envio &&
        (usuario.rol === 'coordinador' ||
          envio.vendedorId === usuario.id ||
          envio.compradorId === usuario.id);
      if (!permitido) throw new NoEncontradoError('Envío no encontrado');
      return {
        subpedidoId: envio.subpedidoId,
        courierId: envio.courierId,
        guia: envio.guia,
        estado: envio.estado,
        estadoActualizadoEn: envio.estadoActualizadoEn,
        entregadoEn: envio.entregadoEn,
        distritoDestino: envio.distritoDestino,
        historial: (await tx.envios.historial(envio.id)).map((h) => ({
          estado: h.estado,
          fecha: h.fechaCourier,
        })),
      };
    });
  }

  async listarCouriers() {
    return this.uow.ejecutar((tx) => tx.couriers.listar());
  }

  // Strangler Fig: activar la API de un courier (o volver a archivo) es cambiar su marca
  // (ESC-STRANGLER-01, DEC-29): el flag modo_integracion de la tabla courier (ADR-LOG-03)
  async cambiarModoIntegracion(courierId: string, modo: unknown) {
    if (modo !== 'ARCHIVO' && modo !== 'API') {
      throw new SolicitudInvalidaError('modoIntegracion debe ser ARCHIVO o API');
    }
    return this.uow.ejecutar(async (tx) => {
      const courier = await tx.couriers.obtener(courierId);
      if (!courier) throw new NoEncontradoError('Courier no encontrado');
      await tx.couriers.cambiarModo(courierId, modo as ModoIntegracion);
      return { ...courier, modoIntegracion: modo as ModoIntegracion };
    });
  }

  private async cambiarEstado(
    tx: TxLogistica,
    envio: Envio,
    estado: EstadoComun,
    estadoOriginal: string | null,
    fecha: Date,
  ) {
    envio.estado = estado;
    envio.estadoActualizadoEn = this.reloj();
    await tx.envios.guardar(envio);
    await tx.envios.agregarHistorial({
      envioId: envio.id,
      estado,
      estadoOriginal,
      fechaCourier: fecha,
      recibidoEn: this.reloj(),
    });
  }
}

export function leerFecha(valor: unknown): Date {
  const fecha = typeof valor === 'string' ? new Date(valor) : new Date(Number.NaN);
  if (Number.isNaN(fecha.getTime())) throw new SolicitudInvalidaError('fecha inválida');
  return fecha;
}

export function leerEvidencia(valor: unknown): Evidencia | undefined {
  if (valor === undefined || valor === null) return undefined;
  const e = valor as Partial<Evidencia>;
  if (!TIPOS_EVIDENCIA.includes(e.tipo as string) || typeof e.ref !== 'string' || !e.ref) {
    throw new SolicitudInvalidaError('evidencia debe tener tipo (foto, firma o codigo) y ref');
  }
  return { tipo: e.tipo as Evidencia['tipo'], ref: e.ref };
}

export function esEstadoComun(valor: string): valor is EstadoComun {
  return (ESTADOS as readonly string[]).includes(valor);
}
