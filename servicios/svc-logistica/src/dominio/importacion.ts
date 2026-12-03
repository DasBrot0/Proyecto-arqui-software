import { ReglaNegocioError, SolicitudInvalidaError } from './errores';
import { leerEvidencia, leerFecha, type EstadoNormalizado, type ServicioEnvios } from './envios';
import type { EstadoComun } from './modelo';
import type { ArchivoCourier, FuenteArchivos, UnidadDeTrabajo } from './puertos';

// logistica-importador como Pipe-and-Filter: cada filtro recibe un flujo y entrega otro, sin
// conocer a los demás; la tubería los encadena:
//   descargar -> parsear -> normalizar -> persistir/publicar
export type Filtro<E, S> = (entrada: AsyncIterable<E>) => AsyncIterable<S>;

export interface FilaEstado {
  courierId: string;
  archivo: string;
  linea: number;
  guia: string;
  estadoExterno: string;
  fecha: string;
  evidenciaTipo?: string;
  evidenciaRef?: string;
}

export interface Rechazo {
  archivo: string;
  linea: number;
  motivo: string;
}

export interface ReporteImportacion {
  archivos: number;
  filas: number;
  aplicadas: number;
  ignoradas: number;
  rechazadas: Rechazo[];
}

export function nuevoReporte(): ReporteImportacion {
  return { archivos: 0, filas: 0, aplicadas: 0, ignoradas: 0, rechazadas: [] };
}

// Filtro 1: descarga los archivos de los couriers que todavía se integran por ARCHIVO
export function descargar(
  fuente: FuenteArchivos,
  reporte: ReporteImportacion,
): Filtro<string, ArchivoCourier> {
  return async function* (courierIds) {
    for await (const courierId of courierIds) {
      for (const archivo of await fuente.descargar(courierId)) {
        reporte.archivos++;
        yield archivo;
      }
    }
  };
}

// Filtro 2: CSV con cabecera guia,estado,fecha,evidencia_tipo,evidencia_ref
export function parsear(reporte: ReporteImportacion): Filtro<ArchivoCourier, FilaEstado> {
  return async function* (archivos) {
    for await (const archivo of archivos) {
      const lineas = archivo.contenido.split(/\r?\n/);
      const cabecera = (lineas[0] ?? '').split(',').map((c) => c.trim().toLowerCase());
      const col = (nombre: string) => cabecera.indexOf(nombre);
      if (col('guia') < 0 || col('estado') < 0 || col('fecha') < 0) {
        reporte.rechazadas.push({ archivo: archivo.nombre, linea: 1, motivo: 'Cabecera inválida' });
        continue;
      }
      for (let i = 1; i < lineas.length; i++) {
        if (lineas[i].trim() === '') continue;
        reporte.filas++;
        const celdas = lineas[i].split(',').map((c) => c.trim());
        const fila: FilaEstado = {
          courierId: archivo.courierId,
          archivo: archivo.nombre,
          linea: i + 1,
          guia: celdas[col('guia')] ?? '',
          estadoExterno: celdas[col('estado')] ?? '',
          fecha: celdas[col('fecha')] ?? '',
          evidenciaTipo: celdas[col('evidencia_tipo')] || undefined,
          evidenciaRef: celdas[col('evidencia_ref')] || undefined,
        };
        if (!fila.guia || !fila.estadoExterno || !fila.fecha) {
          reporte.rechazadas.push({
            archivo: fila.archivo,
            linea: fila.linea,
            motivo: 'Fila incompleta',
          });
          continue;
        }
        yield fila;
      }
    }
  };
}

// Filtro 3: traduce al modelo común con la tabla de equivalencias de cada courier
export function normalizar(
  uow: UnidadDeTrabajo,
  reporte: ReporteImportacion,
): Filtro<FilaEstado, EstadoNormalizado> {
  const cache = new Map<string, Map<string, EstadoComun>>();
  return async function* (filas) {
    for await (const fila of filas) {
      if (!cache.has(fila.courierId)) {
        cache.set(
          fila.courierId,
          await uow.ejecutar((tx) => tx.couriers.equivalencias(fila.courierId)),
        );
      }
      const estado = cache.get(fila.courierId)!.get(fila.estadoExterno.toUpperCase());
      try {
        if (!estado) throw new ReglaNegocioError(`Estado sin equivalencia: ${fila.estadoExterno}`);
        yield {
          courierId: fila.courierId,
          guia: fila.guia,
          estado,
          estadoOriginal: fila.estadoExterno,
          fecha: leerFecha(fila.fecha),
          evidencia: fila.evidenciaTipo
            ? leerEvidencia({ tipo: fila.evidenciaTipo, ref: fila.evidenciaRef })
            : undefined,
        };
      } catch (err) {
        if (!(err instanceof ReglaNegocioError || err instanceof SolicitudInvalidaError)) throw err;
        reporte.rechazadas.push({ archivo: fila.archivo, linea: fila.linea, motivo: err.message });
      }
    }
  };
}

// Filtro final (sumidero): persiste cada estado con el mismo caso de uso que los webhooks,
// que escribe EntregaConfirmada en el outbox cuando corresponde.
export async function persistirYPublicar(
  envios: ServicioEnvios,
  estados: AsyncIterable<EstadoNormalizado>,
  reporte: ReporteImportacion,
): Promise<void> {
  for await (const estado of estados) {
    try {
      const resultado = await envios.aplicarEstado(estado);
      if (resultado === 'aplicado') reporte.aplicadas++;
      else reporte.ignoradas++;
    } catch (err) {
      reporte.rechazadas.push({
        archivo: estado.courierId,
        linea: 0,
        motivo: `Guía ${estado.guia}: ${(err as Error).message}`,
      });
    }
  }
}

async function* desde<T>(valores: T[]): AsyncIterable<T> {
  yield* valores;
}

// ESC-LOG-07 (Pipe-and-Filter, DEC-27) y ESC-STRANGLER-01 (DEC-29).
// Tubería completa. Solo procesa couriers con modo_integracion = ARCHIVO (Strangler Fig): al
// migrar un courier a API deja de importarse; cuando ninguno quede en ARCHIVO, se retira.
export async function importarEstados(
  uow: UnidadDeTrabajo,
  fuente: FuenteArchivos,
  envios: ServicioEnvios,
): Promise<ReporteImportacion> {
  const reporte = nuevoReporte();
  const couriers = await uow.ejecutar((tx) => tx.couriers.listar());
  const deArchivo = couriers.filter((c) => c.activo && c.modoIntegracion === 'ARCHIVO');
  const archivos: ArchivoCourier[] = [];
  const registrarArchivo: Filtro<ArchivoCourier, ArchivoCourier> = async function* (entrada) {
    for await (const a of entrada) {
      archivos.push(a);
      yield a;
    }
  };
  const flujo = normalizar(
    uow,
    reporte,
  )(
    parsear(reporte)(
      registrarArchivo(descargar(fuente, reporte)(desde(deArchivo.map((c) => c.id)))),
    ),
  );
  await persistirYPublicar(envios, flujo, reporte);
  for (const archivo of archivos) await fuente.marcarProcesado(archivo);
  return reporte;
}
