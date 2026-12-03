import { mkdtemp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FuenteDirectorioLocal } from '../../src/adaptadores/salida/archivos/fuente-directorio-local';
import {
  descargar,
  importarEstados,
  normalizar,
  nuevoReporte,
  parsear,
} from '../../src/dominio/importacion';
import type { ArchivoCourier } from '../../src/dominio/puertos';
import { entorno, subpedidoCreado } from './ayudas';

async function aLista<T>(flujo: AsyncIterable<T>): Promise<T[]> {
  const lista: T[] = [];
  for await (const x of flujo) lista.push(x);
  return lista;
}

async function* desde<T>(valores: T[]) {
  yield* valores;
}

describe('Filtros del importador', () => {
  it('parsear lee el CSV y descarta filas incompletas o cabeceras inválidas', async () => {
    const reporte = nuevoReporte();
    const archivos: ArchivoCourier[] = [
      {
        courierId: 'courier-provincia',
        nombre: 'a.csv',
        contenido:
          'guia,estado,fecha,evidencia_tipo,evidencia_ref\nG1,10,2026-11-20T10:00:00Z,,\n\nG2,,2026-11-20T10:00:00Z,,',
      },
      { courierId: 'courier-provincia', nombre: 'b.csv', contenido: 'x,y\n1,2' },
    ];
    const filas = await aLista(parsear(reporte)(desde(archivos)));
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ guia: 'G1', estadoExterno: '10', linea: 2 });
    expect(reporte.rechazadas.map((r) => r.motivo)).toEqual([
      'Fila incompleta',
      'Cabecera inválida',
    ]);
  });

  it('normalizar traduce con las equivalencias y rechaza estados desconocidos', async () => {
    const { almacen } = entorno();
    const reporte = nuevoReporte();
    const base = {
      courierId: 'courier-provincia',
      archivo: 'a.csv',
      guia: 'G1',
      fecha: '2026-11-20T10:00:00Z',
    };
    const salida = await aLista(
      normalizar(
        almacen,
        reporte,
      )(
        desde([
          { ...base, linea: 2, estadoExterno: '40', evidenciaTipo: 'firma', evidenciaRef: 'F-1' },
          { ...base, linea: 3, estadoExterno: '99' },
          { ...base, linea: 4, estadoExterno: '20', fecha: 'mañana' },
        ]),
      ),
    );
    expect(salida).toEqual([
      expect.objectContaining({ estado: 'ENTREGADO', evidencia: { tipo: 'firma', ref: 'F-1' } }),
    ]);
    expect(reporte.rechazadas).toHaveLength(2);
  });

  it('descargar solo entrega lo que hay en la fuente', async () => {
    const reporte = nuevoReporte();
    const fuente = {
      descargar: async (id: string) =>
        id === 'courier-provincia' ? [{ courierId: id, nombre: 'x.csv', contenido: '' }] : [],
      marcarProcesado: async () => undefined,
    };
    const archivos = await aLista(descargar(fuente, reporte)(desde(['courier-provincia', 'otro'])));
    expect(archivos).toHaveLength(1);
    expect(reporte.archivos).toBe(1);
  });
});

describe('Tubería completa (logistica-importador)', () => {
  it('importa el archivo del courier por ARCHIVO, publica EntregaConfirmada y mueve el archivo', async () => {
    const e = entorno();
    const evento = subpedidoCreado('Callao');
    const envio = (await e.envios.alCrearSubpedido(evento))!;
    expect(envio.courierId).toBe('courier-provincia');

    const dir = await mkdtemp(path.join(tmpdir(), 'qhatu-importador-'));
    await mkdir(path.join(dir, 'courier-provincia'));
    await writeFile(
      path.join(dir, 'courier-provincia', '2026-11-20.csv'),
      [
        'guia,estado,fecha,evidencia_tipo,evidencia_ref',
        `${envio.guia},10,2026-11-20T08:00:00Z,,`,
        `${envio.guia},30,2026-11-20T09:00:00Z,,`,
        `${envio.guia},40,2026-11-20T10:00:00Z,codigo,4821`,
        `${envio.guia},40,2026-11-20T10:00:00Z,codigo,4821`,
        'NO-EXISTE,10,2026-11-20T08:00:00Z,,',
        `${envio.guia},77,2026-11-20T08:00:00Z,,`,
      ].join('\n'),
    );
    // Un archivo de un courier ya migrado a API no se procesa
    await mkdir(path.join(dir, 'courier-rapido'));
    await writeFile(
      path.join(dir, 'courier-rapido', 'x.csv'),
      'guia,estado,fecha\nG,PICKED_UP,2026-11-20',
    );

    const reporte = await importarEstados(e.almacen, new FuenteDirectorioLocal(dir), e.envios);
    expect(reporte).toMatchObject({ archivos: 1, filas: 6, aplicadas: 3, ignoradas: 1 });
    expect(reporte.rechazadas).toHaveLength(2);
    const entregas = e.almacen.eventos.filter((ev) => ev.tipo === 'EntregaConfirmada');
    expect(entregas).toHaveLength(1);
    expect(entregas[0].datos).toMatchObject({ evidencia: { tipo: 'codigo', ref: '4821' } });
    expect(await readdir(path.join(dir, 'courier-provincia', 'procesados'))).toEqual([
      '2026-11-20.csv',
    ]);
    expect(await readdir(path.join(dir, 'courier-rapido'))).toEqual(['x.csv']);

    // Strangler Fig: al migrar el courier a API, el importador ya no lo procesa
    await e.envios.cambiarModoIntegracion('courier-provincia', 'API');
    const vacio = await importarEstados(e.almacen, new FuenteDirectorioLocal(dir), e.envios);
    expect(vacio.archivos).toBe(0);
    expect(await new FuenteDirectorioLocal(path.join(dir, 'no-existe')).descargar('x')).toEqual([]);
  });
});
