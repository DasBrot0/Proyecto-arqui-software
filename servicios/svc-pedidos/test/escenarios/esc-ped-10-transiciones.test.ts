import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MaquinaEstados,
  TRANSICIONES_POR_DEFECTO,
  type Entidad,
  type EstadoPedido,
  type Transicion,
} from '../../src/dominio/estados';

// ESC-PED-10 (Mantenibilidad) · ADR-TAC-PED-10: parametrización. Las transiciones permitidas son
// filas de `transicion_estado`; esta suite se genera desde las migraciones y verifica, para cada
// par de estados, que solo se acepten las transiciones de la tabla.

const MIGRACIONES = path.resolve(__dirname, '../../migraciones');

// Lee las filas `INSERT INTO transicion_estado ... VALUES (...)` de un archivo SQL
function filasDe(sql: string): Transicion[] {
  const filas: Transicion[] = [];
  for (const bloque of sql.split(/INSERT INTO transicion_estado/i).slice(1)) {
    const valores = bloque.split(/ON CONFLICT|;/i)[0];
    for (const m of valores.matchAll(/\('(\w+)',\s*'(\w+)',\s*'(\w+)',\s*'(\w+)'\)/g)) {
      filas.push({
        entidad: m[1] as Entidad,
        origen: m[2] as EstadoPedido,
        destino: m[3] as EstadoPedido,
        evento: m[4],
      });
    }
  }
  return filas;
}

function tablaDesde(archivos: string[]): Transicion[] {
  return archivos.flatMap((a) => filasDe(readFileSync(a, 'utf8')));
}

const archivos = readdirSync(MIGRACIONES)
  .filter((a) => a.endsWith('.sql'))
  .sort()
  .map((a) => path.join(MIGRACIONES, a));

// Un caso por cada (entidad, origen, destino) con los estados que aparecen en la tabla
function casos(tabla: Transicion[]) {
  const resultado: [Entidad, EstadoPedido, EstadoPedido, boolean][] = [];
  for (const entidad of ['pedido', 'subpedido'] as Entidad[]) {
    const filas = tabla.filter((t) => t.entidad === entidad);
    const estados = [...new Set(filas.flatMap((t) => [t.origen, t.destino]))].sort();
    for (const origen of estados) {
      for (const destino of estados) {
        if (origen === destino) continue;
        const permitida = filas.some((t) => t.origen === origen && t.destino === destino);
        resultado.push([entidad, origen, destino, permitida]);
      }
    }
  }
  return resultado;
}

const tabla = tablaDesde(archivos);

describe('ESC-PED-10: regresión del flujo de estados generada desde transicion_estado', () => {
  it('las migraciones definen transiciones y la copia en memoria coincide con la tabla', () => {
    expect(tabla.length).toBeGreaterThan(10);
    const clave = (t: Transicion) => `${t.entidad}:${t.origen}>${t.destino}:${t.evento}`;
    expect(TRANSICIONES_POR_DEFECTO.map(clave).sort()).toEqual(tabla.map(clave).sort());
  });

  it.each(casos(tabla))('%s %s → %s permitida=%s', (entidad, origen, destino, permitida) => {
    expect(new MaquinaEstados(tabla).permite(entidad, origen, destino)).toBe(permitida);
  });

  it('agregar «listo para recojo» es agregar filas: la suite generada sigue pasando', () => {
    const fixture = path.resolve(__dirname, 'fixtures/004_listo_para_recojo.sql');
    const ampliada = tablaDesde([...archivos, fixture]);
    const maquina = new MaquinaEstados(ampliada);
    const nuevo = 'listo_para_recojo' as EstadoPedido;
    expect(maquina.permite('subpedido', 'en_preparacion', nuevo)).toBe(true);
    expect(maquina.permite('subpedido', nuevo, 'entregado')).toBe(true);
    expect(maquina.permite('subpedido', nuevo, 'pendiente_pago')).toBe(false);
    const generados = casos(ampliada);
    expect(generados.length).toBeGreaterThan(casos(tabla).length);
    for (const [entidad, origen, destino, permitida] of generados) {
      expect(maquina.permite(entidad, origen, destino)).toBe(permitida);
    }
  });
});
