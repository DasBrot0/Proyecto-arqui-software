import { createHash, randomUUID } from 'node:crypto';
import { aCentimos, aMonto, MONEDA } from '../dinero';
import { ConflictoError, NoEncontradoError, SolicitudInvalidaError } from '../errores';
import { crearEvento } from '../eventos';
import { CUENTA_CUSTODIA, CUENTA_PASARELA, crearAsiento } from '../libro-mayor';
import type { Cobro, EstadoCobro, ItemCobro, Retencion } from '../modelo';
import type { PasarelaPagos, Transaccion, UnidadDeTrabajo } from '../puertos';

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

export interface ResultadoCobro {
  cobro: Cobro;
  nuevo: boolean;
}

// Caso de uso: iniciar el cobro (RF-PAG-01). Idempotency-Key = pedidoId, así un doble clic o un
// reintento de Pedidos nunca genera un segundo cargo. Si la pasarela no responde en 10 s el cobro
// queda pendiente y el verificador consulta su estado después (ESC-PAG-01).
export class IniciarCobro {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly pasarela: PasarelaPagos,
    private readonly tasaPorDefecto: number,
    private readonly tiempoLimiteMs = 10_000,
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
    await this.registrarEnPasarela(cobro);
    return { cobro, nuevo: true };
  }

  // Registra el cobro en la pasarela; si falla o vence el tiempo, queda pendiente sin referencia.
  async registrarEnPasarela(cobro: Cobro): Promise<void> {
    try {
      const r = await conTiempoLimite(
        this.pasarela.crearCobro({
          cobroId: cobro.id,
          pedidoId: cobro.pedidoId,
          montoCentimos: cobro.montoCentimos,
          idempotencyKey: cobro.idempotencyKey,
        }),
        this.tiempoLimiteMs,
      );
      cobro.referenciaPasarela = r.referencia;
      cobro.urlPago = r.urlPago ?? null;
      cobro.actualizadoEn = this.reloj();
      await this.uow.ejecutar(async (tx) => {
        const actual = await tx.cobros.buscarPorId(cobro.id);
        if (!actual) return;
        actual.referenciaPasarela = cobro.referenciaPasarela;
        actual.urlPago = cobro.urlPago;
        actual.actualizadoEn = cobro.actualizadoEn;
        await tx.cobros.actualizar(actual);
      });
    } catch {
      // Sin respuesta de la pasarela: el verificador de pendientes reintenta con la misma clave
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
// el estado se confirma preguntando a la pasarela por el puerto (ESC-PAG-06). Un webhook duplicado
// no tiene efecto porque la transición desde `pendiente` es condicional.
export class ConfirmarPago {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly pasarela: PasarelaPagos,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async desdePasarela(referencia: string): Promise<EstadoCobro> {
    const cobro = await this.uow.ejecutar((tx) => tx.cobros.buscarPorReferencia(referencia));
    if (!cobro) throw new NoEncontradoError(`No existe un cobro con la referencia ${referencia}`);
    if (cobro.estado !== 'pendiente') return cobro.estado;

    const resultado = await this.pasarela.consultarEstado(referencia);
    if (resultado.estado === 'pendiente') return 'pendiente';

    return this.uow.ejecutar(async (tx) => {
      const actual = await tx.cobros.buscarPorId(cobro.id);
      if (!actual || actual.estado !== 'pendiente') return actual?.estado ?? 'pendiente';
      const ahora = this.reloj();
      const montoCoincide =
        resultado.montoCentimos === undefined || resultado.montoCentimos === actual.montoCentimos;
      if (resultado.estado === 'aprobado' && montoCoincide) {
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

// Caso de uso: consulta periódica (cada 30 s) de los cobros que siguen pendientes, por si el
// webhook nunca llegó o la pasarela no respondió al crear el cobro (ESC-PAG-01, ESC-PAG-03).
export class VerificarCobrosPendientes {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly iniciar: IniciarCobro,
    private readonly confirmar: ConfirmarPago,
    private readonly antiguedadMs = 30_000,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async ejecutar(): Promise<{ revisados: number; errores: number }> {
    const limite = new Date(this.reloj().getTime() - this.antiguedadMs);
    const pendientes = await this.uow.ejecutar((tx) => tx.cobros.pendientes(limite, 100));
    let errores = 0;
    for (const cobro of pendientes) {
      try {
        if (!cobro.referenciaPasarela) await this.iniciar.registrarEnPasarela(cobro);
        else await this.confirmar.desdePasarela(cobro.referenciaPasarela);
      } catch {
        errores++;
      }
    }
    return { revisados: pendientes.length, errores };
  }
}
