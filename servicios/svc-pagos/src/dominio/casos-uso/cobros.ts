import { createHash, randomUUID } from 'node:crypto';
import { aCentimos, aMonto, MONEDA } from '../dinero';
import {
  ConflictoError,
  FirmaInvalidaError,
  NoEncontradoError,
  SolicitudInvalidaError,
} from '../errores';
import { crearEvento } from '../eventos';
import { CUENTA_CUSTODIA, CUENTA_PASARELA, crearAsiento } from '../libro-mayor';
import type { Cobro, EstadoCobro, ItemCobro, Retencion } from '../modelo';
import type {
  NotificacionWebhook,
  ObservadorCobros,
  PasarelaPagos,
  Transaccion,
  UnidadDeTrabajo,
} from '../puertos';

export const PRODUCTOR = 'svc-pagos';
export const CATEGORIA_POR_DEFECTO = 'general';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SubpedidoCobro {
  subpedidoId: string;
  vendedorId: string;
  montoCentimos: number;
  items: ItemCobro[];
}

export interface SolicitudCobro {
  idempotencyKey: string;
  pedidoId: string;
  compradorId: string | null;
  montoCentimos: number;
  subpedidos: SubpedidoCobro[];
}

function uuid(valor: unknown, campo: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) {
    throw new SolicitudInvalidaError(`${campo} debe ser un UUID`);
  }
  return valor;
}

// Valida el cuerpo de POST /v1/cobros (contratos/apis/cobros.v1.yaml).
export function validarSolicitudCobro(clave: unknown, cuerpo: unknown): SolicitudCobro {
  if (typeof clave !== 'string' || clave.trim() === '' || clave.length > 200) {
    throw new SolicitudInvalidaError('Falta la cabecera Idempotency-Key');
  }
  const c = (cuerpo ?? {}) as Record<string, unknown>;
  if (c.moneda !== MONEDA) throw new SolicitudInvalidaError('moneda debe ser PEN');
  const montoCentimos = aCentimos(c.monto);
  if (montoCentimos <= 0) throw new SolicitudInvalidaError('monto debe ser mayor que cero');
  const subpedidos = c.subpedidos === undefined ? [] : c.subpedidos;
  if (!Array.isArray(subpedidos)) throw new SolicitudInvalidaError('subpedidos debe ser una lista');
  const detalle = subpedidos.map((s: Record<string, unknown>, i: number) => {
    if (!Array.isArray(s?.items) || s.items.length === 0) {
      throw new SolicitudInvalidaError(`subpedidos[${i}].items debe tener al menos un ítem`);
    }
    return {
      subpedidoId: uuid(s.subpedidoId, `subpedidos[${i}].subpedidoId`),
      vendedorId: uuid(s.vendedorId, `subpedidos[${i}].vendedorId`),
      montoCentimos: aCentimos(s.monto),
      items: s.items.map((it: Record<string, unknown>) => {
        if (!Number.isInteger(it?.cantidad) || (it.cantidad as number) < 1) {
          throw new SolicitudInvalidaError('cantidad debe ser un entero mayor que cero');
        }
        return { productoId: uuid(it.productoId, 'productoId'), cantidad: it.cantidad as number };
      }),
    };
  });
  if (detalle.length > 0) {
    const suma = detalle.reduce((t, s) => t + s.montoCentimos, 0);
    if (suma !== montoCentimos) {
      throw new SolicitudInvalidaError('La suma de los subpedidos no coincide con el monto');
    }
  }
  return {
    idempotencyKey: clave,
    pedidoId: uuid(c.pedidoId, 'pedidoId'),
    compradorId: c.compradorId === undefined ? null : uuid(c.compradorId, 'compradorId'),
    montoCentimos,
    subpedidos: detalle,
  };
}

function huellaDe(s: SolicitudCobro): string {
  const { idempotencyKey: _clave, ...contenido } = s;
  return createHash('sha256').update(JSON.stringify(contenido)).digest('hex');
}

// Agrupa los ítems de todos los subpedidos (PagoConfirmado.items, para que Catálogo descuente stock)
export function agregarItems(retenciones: Pick<Retencion, 'items'>[]): ItemCobro[] {
  const total = new Map<string, number>();
  for (const r of retenciones) {
    for (const it of r.items)
      total.set(it.productoId, (total.get(it.productoId) ?? 0) + it.cantidad);
  }
  return [...total].map(([productoId, cantidad]) => ({ productoId, cantidad }));
}

export function conTiempoLimite<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let temporizador: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new Error(`Tiempo de espera agotado (${ms} ms)`)), ms);
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

// Espera a la promesa como máximo `ms`; no la cancela (sigue en segundo plano).
function esperarComoMaximo(promesa: Promise<unknown>, ms: number): Promise<void> {
  let temporizador: NodeJS.Timeout | undefined;
  const limite = new Promise<void>((resolver) => {
    temporizador = setTimeout(resolver, ms);
  });
  return Promise.race([promesa.then(() => undefined), limite]).finally(() =>
    clearTimeout(temporizador),
  );
}

export interface ResultadoCobro {
  cobro: Cobro;
  nuevo: boolean;
}

export interface TiemposCobro {
  // Tiempo de espera de la llamada de cargo a la pasarela (ADR-TAC-PAG-01: 10 s)
  tiempoLimiteMs: number;
  // Tiempo máximo que POST /v1/cobros espera a la pasarela antes de responder `pendiente`. Es menor
  // que el tiempo de espera de svc-pedidos (5 s) para que Pedidos nunca corte antes que Pagos.
  tiempoRespuestaMs: number;
}

export const TIEMPOS_COBRO: TiemposCobro = { tiempoLimiteMs: 10_000, tiempoRespuestaMs: 3_000 };

// Caso de uso: iniciar el cobro (RF-PAG-01). Idempotency-Key = pedidoId, así un doble clic o un
// reintento de Pedidos nunca genera un segundo cargo. Si la pasarela no responde en 10 s el cobro
// queda pendiente y el verificador CONSULTA su estado después; el cargo nunca se repite (ESC-PAG-01).
export class IniciarCobro {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly pasarela: PasarelaPagos,
    private readonly tasaPorDefecto: number,
    private readonly tiempos: TiemposCobro = TIEMPOS_COBRO,
    private readonly observador?: ObservadorCobros,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async ejecutar(clave: unknown, cuerpo: unknown): Promise<ResultadoCobro> {
    const solicitud = validarSolicitudCobro(clave, cuerpo);
    const huella = huellaDe(solicitud);
    const existente = await this.uow.ejecutar((tx) => tx.cobros.buscarPorClave(clave as string));
    if (existente) return this.repetido(existente, huella);

    const ahora = this.reloj();
    const cobro: Cobro = {
      id: randomUUID(),
      pedidoId: solicitud.pedidoId,
      compradorId: solicitud.compradorId,
      idempotencyKey: solicitud.idempotencyKey,
      huella,
      montoCentimos: solicitud.montoCentimos,
      estado: 'pendiente',
      referenciaPasarela: null,
      urlPago: null,
      motivoRechazo: null,
      creadoEn: ahora,
      actualizadoEn: ahora,
      confirmadoEn: null,
      revisionManualDesde: null,
      cargosEnviados: 0,
      consultasEstado: 0,
      sinRespuestaEn: null,
    };
    try {
      await this.uow.ejecutar(async (tx) => {
        // La comisión vigente al crear el pedido es la que se cobra (ESC-PAG-12)
        const tasa =
          (await tx.comisiones.tasaVigente(CATEGORIA_POR_DEFECTO, ahora)) ?? this.tasaPorDefecto;
        await tx.cobros.crear(cobro);
        for (const s of solicitud.subpedidos) {
          await tx.retenciones.crear(nuevaRetencion(cobro, s, tasa, ahora));
        }
      });
    } catch (err) {
      // Dos solicitudes simultáneas con la misma clave: gana una, la otra devuelve el mismo cobro
      const ganador = await this.uow.ejecutar((tx) =>
        tx.cobros.buscarPorClave(cobro.idempotencyKey),
      );
      if (ganador) return this.repetido(ganador, huella);
      throw err;
    }
    // El cargo sigue en segundo plano hasta su tiempo de espera (10 s); la respuesta no lo espera
    // más de tiempoRespuestaMs: con la pasarela lenta, Pedidos recibe `pendiente` a tiempo.
    await esperarComoMaximo(this.registrarEnPasarela(cobro), this.tiempos.tiempoRespuestaMs);
    return { cobro: { ...cobro }, nuevo: true };
  }

  // Envía el cargo a la pasarela UNA sola vez. Si falla o vence el tiempo, el cobro queda
  // pendiente sin referencia: no se sabe si hubo cargo y lo resuelve la consulta de estado.
  private async registrarEnPasarela(cobro: Cobro): Promise<void> {
    try {
      await this.uow.ejecutar((tx) => tx.cobros.sumarCargoEnviado(cobro.id));
      const r = await conTiempoLimite(
        this.pasarela.crearCobro({
          cobroId: cobro.id,
          pedidoId: cobro.pedidoId,
          montoCentimos: cobro.montoCentimos,
          idempotencyKey: cobro.idempotencyKey,
        }),
        this.tiempos.tiempoLimiteMs,
      );
      cobro.referenciaPasarela = r.referencia;
      cobro.urlPago = r.urlPago ?? null;
      cobro.actualizadoEn = this.reloj();
      await this.uow.ejecutar(async (tx) => {
        const actual = await tx.cobros.buscarPorId(cobro.id);
        if (!actual) return;
        actual.referenciaPasarela ??= cobro.referenciaPasarela;
        actual.urlPago = cobro.urlPago;
        actual.actualizadoEn = cobro.actualizadoEn;
        await tx.cobros.actualizar(actual);
      });
    } catch (err) {
      await this.uow
        .ejecutar((tx) => tx.cobros.marcarSinRespuesta(cobro.id, this.reloj()))
        .catch(() => undefined);
      this.observador?.sinRespuesta(cobro, String(err));
    }
  }

  private repetido(existente: Cobro, huella: string): ResultadoCobro {
    if (existente.huella !== huella) {
      throw new ConflictoError('Idempotency-Key reutilizada con otro contenido');
    }
    return { cobro: existente, nuevo: false };
  }
}

function nuevaRetencion(cobro: Cobro, s: SubpedidoCobro, tasa: number, ahora: Date): Retencion {
  return {
    id: randomUUID(),
    cobroId: cobro.id,
    pedidoId: cobro.pedidoId,
    subpedidoId: s.subpedidoId,
    vendedorId: s.vendedorId,
    montoCentimos: s.montoCentimos,
    montoReembolsadoCentimos: 0,
    tasaComision: tasa,
    comisionCentimos: 0,
    items: s.items,
    estado: 'PENDIENTE_PAGO',
    entregadoEn: null,
    reclamoHasta: null,
    disputaId: null,
    liberadaEn: null,
    liquidacionId: null,
    actualizadoEn: ahora,
  };
}

// Caso de uso: confirmar el resultado del cobro (RF-PAG-02). El webhook solo dispara la consulta:
// su autenticidad la verifica el adaptador de la pasarela (firma y marca de tiempo, ESC-PAG-06) y el
// estado se confirma preguntando a la pasarela por el puerto. Un webhook duplicado no tiene efecto
// porque la transición desde `pendiente` es condicional.
export class ConfirmarPago {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly pasarela: PasarelaPagos,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async desdeWebhook(notificacion: NotificacionWebhook): Promise<EstadoCobro> {
    const r = await this.pasarela.verificarWebhook(notificacion);
    if (!r.valida) {
      if (r.motivo === 'formato') throw new SolicitudInvalidaError('Cuerpo del webhook inválido');
      await this.uow
        .ejecutar((tx) =>
          tx.webhooksRechazados.registrar({
            motivo: r.motivo as 'firma_invalida' | 'fuera_de_ventana',
            origen: notificacion.origen?.slice(0, 64) ?? null,
            referenciaDeclarada: r.referencia?.slice(0, 120) ?? null,
            recibidoEn: notificacion.ahora,
          }),
        )
        .catch(() => undefined);
      throw new FirmaInvalidaError(r.motivo);
    }
    return this.desdePasarela(r.referencia);
  }

  async desdePasarela(referencia: string): Promise<EstadoCobro> {
    const cobro = await this.uow.ejecutar((tx) => tx.cobros.buscarPorReferencia(referencia));
    if (!cobro) throw new NoEncontradoError(`No existe un cobro con la referencia ${referencia}`);
    return this.resolver(cobro);
  }

  // Consulta el estado (solo lectura) y aplica el resultado. Si la pasarela no tiene ningún cargo
  // para un cobro que nunca recibió referencia, no hubo cargo: se rechaza y el comprador puede
  // volver a pagar. Con referencia, «inexistente» significa que el comprador aún no paga.
  async resolver(cobro: Cobro): Promise<EstadoCobro> {
    if (cobro.estado !== 'pendiente') return cobro.estado;
    await this.uow.ejecutar((tx) => tx.cobros.sumarConsultaEstado(cobro.id));
    const resultado = await this.pasarela.consultarEstado({
      referencia: cobro.referenciaPasarela,
      pedidoId: cobro.pedidoId,
      idempotencyKey: cobro.idempotencyKey,
    });
    const sinCargo = resultado.estado === 'inexistente' && !cobro.referenciaPasarela;
    if (resultado.estado === 'pendiente' || (resultado.estado === 'inexistente' && !sinCargo)) {
      if (resultado.referencia && !cobro.referenciaPasarela) {
        await this.guardarReferencia(cobro.id, resultado.referencia);
      }
      return 'pendiente';
    }

    return this.uow.ejecutar(async (tx) => {
      const actual = await tx.cobros.buscarPorId(cobro.id);
      if (!actual || actual.estado !== 'pendiente') return actual?.estado ?? 'pendiente';
      const ahora = this.reloj();
      actual.referenciaPasarela ??= resultado.referencia ?? null;
      const montoCoincide =
        resultado.montoCentimos === undefined || resultado.montoCentimos === actual.montoCentimos;
      if (sinCargo) {
        await this.rechazar(tx, actual, 'la pasarela no registró el cargo', ahora);
      } else if (resultado.estado === 'aprobado' && montoCoincide) {
        await this.confirmar(tx, actual, ahora);
      } else {
        await this.rechazar(
          tx,
          actual,
          montoCoincide ? (resultado.motivo ?? 'rechazado por la pasarela') : 'monto no coincide',
          ahora,
        );
      }
      return actual.estado;
    });
  }

  private async guardarReferencia(cobroId: string, referencia: string): Promise<void> {
    await this.uow.ejecutar(async (tx) => {
      const actual = await tx.cobros.buscarPorId(cobroId);
      if (!actual || actual.referenciaPasarela) return;
      actual.referenciaPasarela = referencia;
      actual.actualizadoEn = this.reloj();
      await tx.cobros.actualizar(actual);
    });
  }

  private async confirmar(tx: Transaccion, cobro: Cobro, ahora: Date): Promise<void> {
    cobro.estado = 'confirmado';
    cobro.confirmadoEn = ahora;
    cobro.actualizadoEn = ahora;
    await tx.cobros.actualizar(cobro);
    const retenciones = await tx.retenciones.porCobro(cobro.id);
    for (const r of retenciones) {
      r.estado = 'RETENIDA';
      r.actualizadoEn = ahora;
      await tx.retenciones.actualizar(r);
    }
    // El dinero cobrado queda en custodia hasta la liberación o el reembolso
    await tx.libro.registrar(
      crearAsiento(
        'COBRO_CONFIRMADO',
        cobro.id,
        [
          { cuenta: CUENTA_PASARELA, montoCentimos: -cobro.montoCentimos },
          { cuenta: CUENTA_CUSTODIA, montoCentimos: cobro.montoCentimos },
        ],
        ahora,
      ),
    );
    const items = agregarItems(retenciones);
    // Vendedores del pedido (campo opcional): svc-tiempo-real les avisa en vivo (ADR-TRE-01)
    const vendedorIds = [...new Set(retenciones.map((r) => r.vendedorId))];
    await tx.outbox.agregar(
      crearEvento(
        'PagoConfirmado',
        PRODUCTOR,
        {
          pagoId: cobro.id,
          pedidoId: cobro.pedidoId,
          monto: aMonto(cobro.montoCentimos),
          moneda: MONEDA,
          confirmadoEn: ahora.toISOString(),
          ...(items.length > 0 ? { items } : {}),
          ...(vendedorIds.length > 0 ? { vendedorIds } : {}),
        },
        cobro.pedidoId,
        ahora,
      ),
    );
  }

  private async rechazar(tx: Transaccion, cobro: Cobro, motivo: string, ahora: Date) {
    cobro.estado = 'rechazado';
    cobro.motivoRechazo = motivo;
    cobro.actualizadoEn = ahora;
    await tx.cobros.actualizar(cobro);
    for (const r of await tx.retenciones.porCobro(cobro.id)) {
      r.estado = 'CANCELADA';
      r.actualizadoEn = ahora;
      await tx.retenciones.actualizar(r);
    }
    await tx.outbox.agregar(
      crearEvento(
        'PagoRechazado',
        PRODUCTOR,
        { pagoId: cobro.id, pedidoId: cobro.pedidoId, motivo },
        cobro.pedidoId,
        ahora,
      ),
    );
  }
}

export interface TiemposVerificacion {
  // Antigüedad mínima de un cobro pendiente para consultarlo (deja actuar primero al webhook)
  antiguedadMs: number;
  // Pasado este tiempo sin estado final: alerta y revisión manual (ADR-TAC-PAG-01: 5 min)
  tiempoMaximoMs: number;
}

export const TIEMPOS_VERIFICACION: TiemposVerificacion = {
  antiguedadMs: 30_000,
  tiempoMaximoMs: 5 * 60_000,
};

export interface ResultadoVerificacion {
  revisados: number;
  resueltos: number;
  enRevisionManual: number;
  errores: number;
}

// Caso de uso: consulta periódica (cada 30 s) de los cobros que siguen pendientes, por si el
// webhook nunca llegó o la pasarela no respondió al crear el cobro (ESC-PAG-01). Solo CONSULTA el
// estado (lectura repetible); nunca vuelve a enviar el cargo. A los 5 min sin estado final marca el
// cobro para revisión manual y deja de consultarlo; la conciliación diaria lo cierra.
export class VerificarCobrosPendientes {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly confirmar: ConfirmarPago,
    private readonly tiempos: TiemposVerificacion = TIEMPOS_VERIFICACION,
    private readonly observador?: ObservadorCobros,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async ejecutar(): Promise<ResultadoVerificacion> {
    const ahora = this.reloj();
    const limite = new Date(ahora.getTime() - this.tiempos.antiguedadMs);
    const pendientes = await this.uow.ejecutar((tx) => tx.cobros.pendientes(limite, 100));
    const r: ResultadoVerificacion = {
      revisados: pendientes.length,
      resueltos: 0,
      enRevisionManual: 0,
      errores: 0,
    };
    for (const cobro of pendientes) {
      try {
        if (ahora.getTime() - cobro.creadoEn.getTime() > this.tiempos.tiempoMaximoMs) {
          await this.marcarRevisionManual(cobro.id, ahora);
          this.observador?.revisionManual(cobro);
          r.enRevisionManual++;
          continue;
        }
        const estado = await this.confirmar.resolver(cobro);
        if (estado !== 'pendiente') {
          r.resueltos++;
          this.observador?.resueltoPorConsulta(cobro, estado);
        }
      } catch {
        r.errores++;
      }
    }
    return r;
  }

  private async marcarRevisionManual(cobroId: string, ahora: Date): Promise<void> {
    await this.uow.ejecutar(async (tx) => {
      const actual = await tx.cobros.buscarPorId(cobroId);
      if (!actual || actual.estado !== 'pendiente') return;
      actual.revisionManualDesde = ahora;
      actual.actualizadoEn = ahora;
      await tx.cobros.actualizar(actual);
    });
  }
}
