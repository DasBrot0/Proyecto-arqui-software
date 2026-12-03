import { crearEvento } from './eventos';
import {
  ConflictoError,
  exigirTexto,
  exigirUuid,
  NoEncontradoError,
  ReglaNegocioError,
  SolicitudInvalidaError,
} from './errores';
import { promedio, type TipoDocumento, type Vendedor } from './modelo';
import {
  sinCache,
  type CachePerfiles,
  type CifradorDocumentos,
  type ProveedorIdentidad,
  type UnidadDeTrabajo,
} from './puertos';

export const PRODUCTOR = 'svc-vendedores';
export const TTL_PERFIL_SEGUNDOS = 30;
export const clavePerfil = (vendedorId: string) => `vendedor:perfil:${vendedorId}`;
export const ESPERA_BASE_MS = 30_000;
export const ESPERA_MAXIMA_MS = 15 * 60_000; // tope de 15 min (ESC-VEN-01, ADR-TAC-VEN-01)
export const MOTIVO_DOCUMENTO_ALTERADO =
  'El documento cifrado no supera la verificación de integridad (posible alteración en la base)';

export interface SolicitudRegistro {
  nombre: unknown;
  tipoDocumento: unknown;
  numeroDocumento: unknown;
  categoria?: unknown;
}

export function validarDocumento(tipo: unknown, numero: unknown): [TipoDocumento, string] {
  if (tipo !== 'DNI' && tipo !== 'RUC') {
    throw new SolicitudInvalidaError('tipoDocumento debe ser DNI o RUC');
  }
  const digitos = tipo === 'DNI' ? 8 : 11;
  if (typeof numero !== 'string' || !new RegExp(`^\\d{${digitos}}$`).test(numero)) {
    throw new SolicitudInvalidaError(`El ${tipo} debe tener ${digitos} dígitos`);
  }
  return [tipo, numero];
}

// Reintento con espera creciente: 30 s, 1 min, 2 min... hasta 15 min.
export function esperaReintento(intentos: number): number {
  return Math.min(ESPERA_BASE_MS * 2 ** Math.max(intentos - 1, 0), ESPERA_MAXIMA_MS);
}

// ESC-VEN-11: ninguna vista incluye el documento (ni cifrado ni en claro).
export function vistaPublica(v: Vendedor) {
  return { id: v.id, nombre: v.nombre, categoria: v.categoria, estado: v.estado };
}

export class ServicioVendedores {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly proveedor: ProveedorIdentidad,
    private readonly cifrador: CifradorDocumentos,
    private readonly reloj: () => Date = () => new Date(),
    private readonly cache: CachePerfiles = sinCache,
  ) {}

  // RF-VEN-01: el registro queda PENDIENTE y la verificación ocurre después (ADR-VEN-02).
  // ESC-VEN-01 (disponibilidad): no se llama al proveedor aquí, así que el registro se acepta
  // aunque RENIEC/SUNAT esté caído. ESC-VEN-11 (seguridad): el número se guarda cifrado
  // (AES-256-GCM) y los duplicados se detectan por índice ciego, sin descifrar (ADR-TAC-VEN-11).
  async registrar(vendedorId: string, solicitud: SolicitudRegistro) {
    exigirUuid(vendedorId, 'vendedorId');
    const nombre = exigirTexto(solicitud.nombre, 'nombre', 200);
    const [tipo, numero] = validarDocumento(solicitud.tipoDocumento, solicitud.numeroDocumento);
    const categoria =
      solicitud.categoria === undefined ? 'general' : exigirTexto(solicitud.categoria, 'categoria');
    const indice = this.cifrador.indiceCiego(`${tipo}:${numero}`);
    const ahora = this.reloj();
    return this.uow.ejecutar(async (tx) => {
      if (await tx.vendedores.obtener(vendedorId)) {
        throw new ConflictoError('El vendedor ya está registrado');
      }
      if (await tx.vendedores.obtenerPorIndice(indice)) {
        throw new ConflictoError('El documento ya está registrado por otro vendedor');
      }
      const vendedor: Vendedor = {
        id: vendedorId,
        nombre,
        tipoDocumento: tipo,
        documentoCifrado: this.cifrador.cifrar(numero),
        documentoIndice: indice,
        categoria,
        estado: 'PENDIENTE',
        motivo: null,
        intentosVerificacion: 0,
        proximoIntentoEn: ahora,
        creadoEn: ahora,
        actualizadoEn: ahora,
      };
      await tx.vendedores.guardar(vendedor);
      return vistaPublica(vendedor);
    });
  }

  // ESC-VEN-01 · táctica Reintento (ADR-VEN-02, ADR-TAC-VEN-01, DEC-38; patrón Broker en 8.2).
  // Verificación asíncrona: toma los pendientes cuyo próximo intento ya venció (RF-VEN-02).
  // Implementación de ADR-TAC-VEN-01 en la demo: tarea periódica con SKIP LOCKED y
  // proximo_intento_en (la cola de RabbitMQ con TTL y DLX queda como mejora).
  // Cada registro se trata por separado: un registro con problemas no bloquea al resto del lote.
  async verificarPendientes(limite = 10) {
    const ahora = this.reloj();
    return this.uow.ejecutar(async (tx) => {
      const resumen = { verificados: 0, observados: 0, reintentos: 0, alterados: 0 };
      for (const v of await tx.vendedores.pendientesDeVerificacion(ahora, limite)) {
        let numero: string;
        try {
          numero = this.cifrador.descifrar(v.documentoCifrado);
        } catch {
          // ESC-VEN-11: la etiqueta de AES-GCM no coincide (dato alterado o ilegible en la base).
          // No se reintenta: el registro pasa a revisión manual con el motivo.
          v.estado = 'OBSERVADO';
          v.motivo = MOTIVO_DOCUMENTO_ALTERADO;
          v.proximoIntentoEn = null;
          v.actualizadoEn = ahora;
          await tx.vendedores.guardar(v);
          resumen.alterados++;
          continue;
        }
        try {
          const resultado = await this.proveedor.verificar(v.tipoDocumento, numero, v.nombre);
          v.estado = resultado.coincide ? 'VERIFICADO' : 'OBSERVADO';
          v.motivo = resultado.coincide ? null : (resultado.motivo ?? 'Datos inconsistentes');
          v.proximoIntentoEn = null;
          if (resultado.coincide) resumen.verificados++;
          else resumen.observados++;
        } catch {
          // ProveedorNoDisponibleError o cualquier otra falla del proveedor: se reintenta con
          // espera creciente (ESC-VEN-01), sin límite de intentos mientras siga pendiente.
          v.intentosVerificacion++;
          v.proximoIntentoEn = new Date(ahora.getTime() + esperaReintento(v.intentosVerificacion));
          resumen.reintentos++;
        }
        v.actualizadoEn = ahora;
        await tx.vendedores.guardar(v);
      }
      return resumen;
    });
  }

  // RF-VEN-03: el analista resuelve un registro observado
  async revisar(vendedorId: string, aprobar: unknown, motivo: unknown) {
    if (typeof aprobar !== 'boolean') throw new SolicitudInvalidaError('aprobar debe ser booleano');
    await this.cache.invalidar(clavePerfil(vendedorId));
    return this.uow.ejecutar(async (tx) => {
      const v = await this.obtenerExistente(tx.vendedores.obtener(vendedorId));
      if (v.estado !== 'OBSERVADO') {
        throw new ReglaNegocioError('Solo se revisan registros observados');
      }
      v.estado = aprobar ? 'VERIFICADO' : 'RECHAZADO';
      v.motivo = aprobar ? null : exigirTexto(motivo, 'motivo');
      v.actualizadoEn = this.reloj();
      await tx.vendedores.guardar(v);
      return vistaPublica(v);
    });
  }

  // RF-VEN-10: suspensión + VendedorSuspendido en el outbox, en la misma transacción
  async suspender(vendedorId: string, motivo: unknown) {
    const texto = exigirTexto(motivo, 'motivo');
    const resultado = await this.uow.ejecutar(async (tx) => {
      const v = await this.obtenerExistente(tx.vendedores.obtener(vendedorId));
      if (v.estado === 'SUSPENDIDO') throw new ConflictoError('El vendedor ya está suspendido');
      const ahora = this.reloj();
      v.estado = 'SUSPENDIDO';
      v.motivo = texto;
      v.actualizadoEn = ahora;
      await tx.vendedores.guardar(v);
      await tx.outbox.agregar(
        crearEvento(
          'VendedorSuspendido',
          PRODUCTOR,
          { vendedorId: v.id, motivo: texto, suspendidoEn: ahora.toISOString() },
          v.id,
          ahora,
        ),
      );
      return vistaPublica(v);
    });
    await this.cache.invalidar(clavePerfil(vendedorId));
    return resultado;
  }

  // Solo un vendedor verificado puede publicar (RF-VEN-04)
  async puedePublicar(vendedorId: string): Promise<boolean> {
    const v = await this.uow.ejecutar((tx) => tx.vendedores.obtener(vendedorId));
    return v?.estado === 'VERIFICADO';
  }

  async estadoPropio(vendedorId: string) {
    const v = await this.uow.ejecutar((tx) => tx.vendedores.obtener(vendedorId));
    if (!v) throw new NoEncontradoError('Vendedor no encontrado');
    return { ...vistaPublica(v), motivo: v.motivo, tipoDocumento: v.tipoDocumento };
  }

  // ESC-VEN-03 (rendimiento): táctica «Mantener múltiples copias de datos» (Cache-Aside).
  // Perfil público con cache-aside: primero Redis; si no está, la base y se guarda con TTL de 30 s
  // (ADR-TAC-VEN-03)
  async perfil(vendedorId: string) {
    const enCache = await this.cache.obtener<Awaited<ReturnType<ServicioVendedores['leerPerfil']>>>(
      clavePerfil(vendedorId),
    );
    if (enCache) return enCache;
    const perfil = await this.leerPerfil(vendedorId);
    await this.cache.guardar(clavePerfil(vendedorId), perfil, TTL_PERFIL_SEGUNDOS);
    return perfil;
  }

  private async leerPerfil(vendedorId: string) {
    return this.uow.ejecutar(async (tx) => {
      const v = await tx.vendedores.obtener(vendedorId);
      if (!v) throw new NoEncontradoError('Vendedor no encontrado');
      const reputacion = await tx.reputacion.obtener(vendedorId);
      return {
        ...vistaPublica(v),
        reputacion: { promedio: promedio(reputacion), cantidad: reputacion?.cantidad ?? 0 },
      };
    });
  }

  async listarObservados() {
    const lista = await this.uow.ejecutar((tx) => tx.vendedores.listarPorEstado('OBSERVADO'));
    return lista.map((v) => ({ ...vistaPublica(v), motivo: v.motivo }));
  }

  private async obtenerExistente(promesa: Promise<Vendedor | null>): Promise<Vendedor> {
    const v = await promesa;
    if (!v) throw new NoEncontradoError('Vendedor no encontrado');
    return v;
  }
}
