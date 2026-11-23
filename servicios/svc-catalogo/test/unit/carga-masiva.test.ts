import { describe, expect, it } from 'vitest';
import {
  AlmacenArchivosMemoria,
  AlmacenCatalogoMemoria,
  VENDEDOR_DEMO,
} from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { SanitizadorHtml } from '../../src/adaptadores/salida/terceros/sanitizador-html';
import {
  CargaCanceladaError,
  leerFilas,
  persistir,
  ProcesadorCargas,
  sanitizar,
  separarCsv,
  validar,
} from '../../src/dominio/casos-uso/carga-masiva';
import type { ErrorFila } from '../../src/dominio/puertos';

async function recolectar<T>(flujo: AsyncIterable<T>): Promise<T[]> {
  const lista: T[] = [];
  for await (const x of flujo) lista.push(x);
  return lista;
}

const CSV = [
  'titulo,descripcion,precio,stock',
  'Gorro de lana,"<b>Abrigador</b>, hecho a mano",25.50,10',
  'X,sin título válido,10,1',
  '',
  'Chalina,"Con ""flecos""",abc,2',
  'Poncho,<script>x</script>Andino,120,1',
].join('\n');

function entorno() {
  const uow = new AlmacenCatalogoMemoria([]);
  const archivos = new AlmacenArchivosMemoria();
  return { uow, archivos, procesador: new ProcesadorCargas(uow, archivos, new SanitizadorHtml()) };
}

describe('filtros de la tubería de carga masiva', () => {
  it('separa CSV con comillas y comillas escapadas', () => {
    expect(separarCsv('a,"b,c","d ""e"""')).toEqual(['a', 'b,c', 'd "e"']);
  });

  it('leer → validar → sanitizar entrega productos limpios y reporta rechazos', async () => {
    const rechazos: ErrorFila[] = [];
    const productos = await recolectar(
      sanitizar(
        new SanitizadorHtml(),
        [{ tipo: 'termino', valor: 'poncho' }],
        VENDEDOR_DEMO,
        () => new Date(),
      )(validar(rechazos)(leerFilas(CSV))),
    );
    expect(productos.map((p) => p.titulo)).toEqual(['Gorro de lana', 'Poncho']);
    expect(productos[0].descripcion).toBe('Abrigador, hecho a mano');
    expect(productos[1]).toMatchObject({ descripcion: 'Andino', estadoModeracion: 'en_revision' });
    expect(rechazos.map((r) => r.fila)).toEqual([3, 5]);
  });

  it('persistir agrupa en lotes y se detiene si la carga se canceló', async () => {
    const { uow, procesador, archivos } = entorno();
    const carga = await procesador.registrar(VENDEDOR_DEMO, 'a.csv', CSV);
    expect([...archivos.archivos.keys()][0]).toContain(`cargas/${VENDEDOR_DEMO}/`);
    const rechazos: ErrorFila[] = [];
    const productos = sanitizar(
      new SanitizadorHtml(),
      [],
      VENDEDOR_DEMO,
      () => new Date(),
    )(validar(rechazos)(leerFilas(CSV)));
    const lotes = await recolectar(persistir(uow, carga.id, rechazos, { leidas: 0 }, 1)(productos));
    expect(lotes).toEqual([1, 1, 0]);

    await uow.ejecutar((tx) => tx.cargas.solicitarCancelacion(carga.id));
    const otra = persistir(uow, carga.id, [], { leidas: 0 })(
      sanitizar(
        new SanitizadorHtml(),
        [],
        VENDEDOR_DEMO,
        () => new Date(),
      )(validar([])(leerFilas(CSV))),
    );
    await expect(recolectar(otra)).rejects.toThrow(CargaCanceladaError);
  });
});

describe('ProcesadorCargas', () => {
  it('procesa la carga completa y publica productos y eventos en una transacción', async () => {
    const { uow, procesador } = entorno();
    await procesador.registrar(VENDEDOR_DEMO, 'productos.csv', CSV);
    const resultado = await procesador.procesarSiguiente();
    expect(resultado).toMatchObject({
      estado: 'COMPLETADA',
      filasValidas: 2,
      filasRechazadas: 2,
    });
    expect(uow.outbox.filter((e) => e.tipo === 'ProductoActualizado')).toHaveLength(2);
    expect(await procesador.procesarSiguiente()).toBeNull();
  });

  it('si se cancela antes de procesar, no publica nada', async () => {
    const { uow, procesador } = entorno();
    const carga = await procesador.registrar(VENDEDOR_DEMO, 'productos.csv', CSV);
    await procesador.cancelar(VENDEDOR_DEMO, carga.id);
    expect((await procesador.consultar(VENDEDOR_DEMO, carga.id)).estado).toBe('CANCELADA');
    expect(await procesador.procesarSiguiente()).toBeNull();
    expect(uow.outbox).toHaveLength(0);
  });

  it('si el vendedor cancela durante el proceso, descarta todo lo cargado', async () => {
    const { uow, procesador } = entorno();
    const carga = await procesador.registrar(VENDEDOR_DEMO, 'productos.csv', CSV);
    const tomada = (await uow.ejecutar((tx) => tx.cargas.tomarPendiente()))!;
    await uow.ejecutar((tx) => tx.cargas.solicitarCancelacion(carga.id));
    await procesador.procesar(tomada);
    expect((await procesador.consultar(VENDEDOR_DEMO, carga.id)).estado).toBe('CANCELADA');
    expect(uow.outbox).toHaveLength(0);
  });

  it('marca FALLIDA si el archivo no existe y rechaza entradas inválidas', async () => {
    const { uow, procesador } = entorno();
    const carga = await procesador.registrar(VENDEDOR_DEMO, undefined, CSV);
    await expect(procesador.procesar({ ...carga, archivo: 'no-existe.csv' })).rejects.toThrow(
      'Archivo no encontrado',
    );
    expect((await uow.leer((tx) => tx.cargas.obtener(carga.id)))!.estado).toBe('FALLIDA');
    await expect(procesador.registrar(VENDEDOR_DEMO, 'x', 'sin filas')).rejects.toThrow();
  });

  it('no permite cancelar una carga ya publicada', async () => {
    const { procesador } = entorno();
    const carga = await procesador.registrar(VENDEDOR_DEMO, 'p.csv', CSV);
    await procesador.procesarSiguiente();
    await expect(procesador.cancelar(VENDEDOR_DEMO, carga.id)).rejects.toThrow('ya se publicó');
  });
});
