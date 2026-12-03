import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearProveedorIdentidad } from '../../src/adaptadores/salida/terceros/fabrica-proveedor';
import { ProveedorIdentidadHttp } from '../../src/adaptadores/salida/terceros/proveedor-identidad-http';
import { ProveedorIdentidadSimulado } from '../../src/adaptadores/salida/terceros/proveedor-identidad-simulado';
import { ProveedorNoDisponibleError, type ProveedorIdentidad } from '../../src/dominio/puertos';

// ESC-VEN-10 (ADR-TAC-VEN-10): la verificación solo conoce el puerto ProveedorIdentidad.
// La misma prueba de contrato corre contra cada adaptador; un proveedor nuevo debe pasarla.

let caido = false;
let servidor: Server;
let url = '';

beforeAll(async () => {
  // Proveedor externo falso con las mismas reglas que scripts/proveedor-identidad-http-simulado.mjs
  servidor = createServer((req, res) => {
    let cuerpo = '';
    req.on('data', (p) => (cuerpo += p));
    req.on('end', () => {
      if (caido) return void res.writeHead(503).end();
      const { numeroDocumento } = JSON.parse(cuerpo) as { numeroDocumento: string };
      if (numeroDocumento === '00000000') return void res.writeHead(422).end();
      const r = numeroDocumento.endsWith('9')
        ? { coincide: false, motivo: 'Titular distinto' }
        : { coincide: true };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(r));
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((ok) => servidor.close(() => ok())));

const adaptadores: [string, (fallas: boolean) => ProveedorIdentidad][] = [
  ['simulado', (fallas) => new ProveedorIdentidadSimulado(fallas ? 100 : 0, () => 0)],
  [
    'http',
    (fallas) => {
      caido = fallas;
      return new ProveedorIdentidadHttp(url, 1000);
    },
  ],
];

describe.each(adaptadores)('Contrato de ProveedorIdentidad: adaptador %s', (_nombre, crear) => {
  it('titular coincidente -> coincide', async () => {
    expect(await crear(false).verificar('DNI', '12345678', 'Ana')).toEqual({ coincide: true });
  });

  it('titularidad inconsistente -> no coincide, con motivo', async () => {
    const r = await crear(false).verificar('RUC', '20123456789', 'Ana');
    expect(r.coincide).toBe(false);
    expect(r.motivo).toBeTruthy();
  });

  it('proveedor caído -> ProveedorNoDisponibleError (se reintenta, ESC-VEN-01)', async () => {
    await expect(crear(true).verificar('DNI', '12345678', 'Ana')).rejects.toThrow(
      ProveedorNoDisponibleError,
    );
  });
});

describe('Adaptador http: casos propios del protocolo', () => {
  it('sin conexión o timeout -> ProveedorNoDisponibleError', async () => {
    const p = new ProveedorIdentidadHttp('http://127.0.0.1:1', 200);
    await expect(p.verificar('DNI', '12345678', 'Ana')).rejects.toThrow(ProveedorNoDisponibleError);
  });

  it('4xx del proveedor -> no coincide (revisión manual)', async () => {
    caido = false;
    const r = await new ProveedorIdentidadHttp(url).verificar('DNI', '00000000', 'Ana');
    expect(r).toMatchObject({ coincide: false });
  });
});

describe('Elección del adaptador por configuración (PROVEEDOR_IDENTIDAD)', () => {
  it('crea el adaptador indicado y rechaza valores desconocidos', () => {
    expect(crearProveedorIdentidad({ tipo: 'simulado' })).toBeInstanceOf(
      ProveedorIdentidadSimulado,
    );
    expect(crearProveedorIdentidad({ tipo: 'http', url })).toBeInstanceOf(ProveedorIdentidadHttp);
    expect(() => crearProveedorIdentidad({ tipo: 'http' })).toThrow('PROVEEDOR_IDENTIDAD_URL');
    expect(() => crearProveedorIdentidad({ tipo: 'reniec-v2' })).toThrow('desconocido');
  });
});
