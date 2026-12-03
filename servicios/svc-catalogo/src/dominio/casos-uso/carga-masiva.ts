import { randomUUID } from 'node:crypto';
import { moderar, type ProductoCatalogo, type ReglaModeracion } from '../catalogo';
import { NoEncontradoError, SolicitudInvalidaError } from '../errores';
import type { AlmacenArchivos, Carga, ErrorFila, Sanitizador, UnidadDeTrabajo } from '../puertos';
import { registrarProductoActualizado, validarCampos } from './productos';

// Carga masiva (RF-CAT-03, RF-CAT-14) como PIPE-AND-FILTER: cada filtro es un generador asíncrono
// que recibe un flujo y entrega otro; la tubería los encadena:
//   leer → validar → sanitizar/moderar → persistir (lotes de 100) → publicar (una transacción)

export const TAMANO_LOTE = 100;
export const MAXIMO_FILAS = 10_000;

export type Filtro<E, S> = (entrada: AsyncIterable<E>) => AsyncIterable<S>;

export interface FilaCruda {
  numero: number;
  campos: Record<string, string>;
}

export interface FilaValida {
  numero: number;
  datos: ReturnType<typeof validarCampos>;
}

export class CargaCanceladaError extends Error {}

// Separa una línea CSV respetando comillas ("a,b" es un solo campo; "" es una comilla).
export function separarCsv(linea: string): string[] {
  const campos: string[] = [];
  let actual = '';
  let entreComillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (entreComillas) {
      if (c === '"' && linea[i + 1] === '"') {
        actual += '"';
        i++;
      } else if (c === '"') entreComillas = false;
      else actual += c;
    } else if (c === '"') entreComillas = true;
    else if (c === ',') {
      campos.push(actual);
      actual = '';
    } else actual += c;
  }
  campos.push(actual);
  return campos.map((x) => x.trim());
}

// Filtro 1 (fuente): lee el archivo CSV con cabecera titulo,descripcion,precio,stock,categoriaId
export async function* leerFilas(contenido: string): AsyncIterable<FilaCruda> {
  const lineas = contenido.split(/\r?\n/);
  const cabecera = separarCsv(lineas[0] ?? '');
  for (let i = 1; i < lineas.length && i <= MAXIMO_FILAS; i++) {
    if (!lineas[i].trim()) continue;
    const valores = separarCsv(lineas[i]);
    const campos: Record<string, string> = {};
    cabecera.forEach((nombre, j) => (campos[nombre] = valores[j] ?? ''));
    yield { numero: i + 1, campos };
  }
}

// Filtro 2: valida cada fila con las mismas reglas que la API; las inválidas se reportan.
export function validar(rechazos: ErrorFila[]): Filtro<FilaCruda, FilaValida> {
  return async function* (entrada) {
    for await (const fila of entrada) {
      try {
        const { titulo, descripcion, precio, stock, categoriaId } = fila.campos;
        const datos = validarCampos(
          { titulo, descripcion, precio, stock, categoriaId: categoriaId || undefined },
          false,
        );
        yield { numero: fila.numero, datos };
      } catch (err) {
        rechazos.push({ fila: fila.numero, error: (err as Error).message });
      }
    }
  };
}

// Filtro 3: sanitiza la descripción y aplica la moderación.
export function sanitizar(
  sanitizador: Sanitizador,
  reglas: ReglaModeracion[],
  vendedorId: string,
  ahora: () => Date,
): Filtro<FilaValida, ProductoCatalogo> {
  return async function* (entrada) {
    for await (const fila of entrada) {
      const descripcion = sanitizador.limpiar(fila.datos.descripcion ?? '');
      yield {
        id: randomUUID(),
        vendedorId,
        categoriaId: fila.datos.categoriaId ?? null,
        titulo: fila.datos.titulo!,
        descripcion,
        precio: fila.datos.precio!,
        stock: fila.datos.stock!,
        activo: true,
        ocultoPorSuspension: false,
        estadoModeracion: moderar(`${fila.datos.titulo} ${descripcion}`, reglas),
        atributos: {},
        unidadesVendidas: 0,
        version: 1,
        actualizadoEn: ahora(),
      };
    }
  };
}

// Filtro 4: guarda en lotes de 100 en la tabla de preparación, actualiza el progreso y revisa si
// el vendedor pidió cancelar. Entrega el número de filas guardadas por lote.
export function persistir(
  uow: UnidadDeTrabajo,
  cargaId: string,
  rechazos: ErrorFila[],
  contador: { leidas: number },
  tamanoLote = TAMANO_LOTE,
): Filtro<ProductoCatalogo, number> {
  return async function* (entrada) {
    let lote: ProductoCatalogo[] = [];
    let validas = 0;
    const guardar = async () => {
      validas += lote.length;
      const guardados = lote;
      lote = [];
      await uow.ejecutar(async (tx) => {
        const carga = await tx.cargas.obtener(cargaId);
        if (carga?.cancelar) throw new CargaCanceladaError('Carga cancelada por el vendedor');
        await tx.cargas.guardarFilas(cargaId, guardados);
        await tx.cargas.actualizarProgreso(cargaId, {
          filasLeidas: validas + rechazos.length,
          filasValidas: validas,
          filasRechazadas: rechazos.length,
          errores: rechazos.slice(0, 100),
        });
      });
      contador.leidas = validas + rechazos.length;
      return guardados.length;
    };
    for await (const producto of entrada) {
      lote.push(producto);
      if (lote.length >= tamanoLote) yield await guardar();
    }
    yield await guardar();
  };
}

// Filtro 5 (sumidero): publica todos los productos y sus eventos ProductoActualizado en una sola
// transacción (outbox), y marca la carga como COMPLETADA.
export async function publicar(uow: UnidadDeTrabajo, cargaId: string): Promise<number> {
  return uow.ejecutar(async (tx) => {
    const carga = await tx.cargas.obtener(cargaId);
    if (carga?.cancelar) throw new CargaCanceladaError('Carga cancelada por el vendedor');
    const productos = await tx.cargas.filasPreparadas(cargaId);
    for (const producto of productos) {
      await tx.productos.guardar(producto);
      await registrarProductoActualizado(tx.outbox, producto, `carga:${cargaId}`);
    }
    await tx.cargas.descartarFilas(cargaId);
    await tx.cargas.finalizar(cargaId, 'COMPLETADA');
    return productos.length;
  });
}

export class ProcesadorCargas {
  constructor(
    private readonly uow: UnidadDeTrabajo,
    private readonly archivos: AlmacenArchivos,
    private readonly sanitizador: Sanitizador,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async registrar(vendedorId: string, nombre: unknown, contenido: unknown): Promise<Carga> {
    if (typeof contenido !== 'string' || !contenido.includes('\n')) {
      throw new SolicitudInvalidaError('contenido debe ser un CSV con cabecera y filas');
    }
    const id = randomUUID();
    const archivo = `cargas/${vendedorId}/${id}-${String(nombre ?? 'carga.csv').replace(/[^\w.-]/g, '_')}`;
    await this.archivos.guardar(archivo, contenido);
    const carga: Carga = {
      id,
      vendedorId,
      archivo,
      estado: 'PENDIENTE',
      cancelar: false,
      filasLeidas: 0,
      filasValidas: 0,
      filasRechazadas: 0,
      errores: [],
      creadoEn: this.reloj(),
    };
    await this.uow.ejecutar((tx) => tx.cargas.crear(carga));
    return carga;
  }

  async consultar(vendedorId: string, id: string): Promise<Carga> {
    const carga = await this.uow.leer((tx) => tx.cargas.obtener(id));
    if (!carga || carga.vendedorId !== vendedorId)
      throw new NoEncontradoError('Carga no encontrada');
    return carga;
  }

  async cancelar(vendedorId: string, id: string): Promise<void> {
    const carga = await this.consultar(vendedorId, id);
    if (carga.estado === 'COMPLETADA') {
      throw new SolicitudInvalidaError('La carga ya se publicó');
    }
    await this.uow.ejecutar(async (tx) => {
      await tx.cargas.solicitarCancelacion(id);
      if (carga.estado === 'PENDIENTE') await tx.cargas.finalizar(id, 'CANCELADA');
    });
  }

  // Lo llama el worker: toma una carga pendiente y la pasa por la tubería.
  async procesarSiguiente(): Promise<Carga | null> {
    const carga = await this.uow.ejecutar((tx) => tx.cargas.tomarPendiente());
    if (!carga) return null;
    await this.procesar(carga);
    return this.uow.leer((tx) => tx.cargas.obtener(carga.id));
  }

  async procesar(carga: Carga): Promise<void> {
    const rechazos: ErrorFila[] = [];
    const contador = { leidas: 0 };
    try {
      const contenido = await this.archivos.leer(carga.archivo);
      const reglas = await this.uow.leer((tx) => tx.reglas.activas());
      const tuberia = persistir(
        this.uow,
        carga.id,
        rechazos,
        contador,
      )(
        sanitizar(
          this.sanitizador,
          reglas,
          carga.vendedorId,
          this.reloj,
        )(validar(rechazos)(leerFilas(contenido))),
      );
      for await (const _lote of tuberia) {
        // cada iteración es un lote persistido; el progreso ya quedó guardado
      }
      await publicar(this.uow, carga.id);
    } catch (err) {
      const estado = err instanceof CargaCanceladaError ? 'CANCELADA' : 'FALLIDA';
      // Si se canceló o falló, se descarta todo lo cargado (nada llega al catálogo)
      await this.uow.ejecutar(async (tx) => {
        await tx.cargas.descartarFilas(carga.id);
        await tx.cargas.finalizar(carga.id, estado);
      });
      if (estado === 'FALLIDA') throw err;
    }
  }
}
