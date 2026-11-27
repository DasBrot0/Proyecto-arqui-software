import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearApp } from '../../src/app';
import { BusquedaFalsa, CatalogoFalso, CHOMPA } from '../dobles';

// Prueba de protocolo: un cliente MCP real (el mismo SDK que usa svc-asistente) contra el servidor
describe('catalogo-mcp por Streamable HTTP', () => {
  const busqueda = new BusquedaFalsa();
  const app = crearApp({ busqueda, catalogo: new CatalogoFalso() });
  let servidor: Server;
  let url: URL;

  beforeAll(async () => {
    servidor = app.listen(0);
    await new Promise((r) => servidor.once('listening', r));
    url = new URL(`http://127.0.0.1:${(servidor.address() as AddressInfo).port}/mcp`);
  });
  afterAll(() => new Promise((r) => servidor.close(r)));

  async function conectar() {
    const cliente = new Client({ name: 'prueba', version: '1.0.0' });
    await cliente.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { 'X-Correlation-Id': 'consulta-42' } },
      }),
    );
    return cliente;
  }

  it('publica las 4 herramientas de solo lectura con su JSON Schema (tools/list)', async () => {
    const cliente = await conectar();
    const { tools } = await cliente.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'buscar_productos',
      'listar_categorias',
      'obtener_producto',
      'productos_similares',
    ]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    const buscar = tools.find((t) => t.name === 'buscar_productos');
    expect(buscar?.inputSchema.properties).toHaveProperty('limite');
    await cliente.close();
  });

  it('ejecuta herramientas (tools/call) y propaga el correlationId', async () => {
    const cliente = await conectar();
    const r = await cliente.callTool({
      name: 'buscar_productos',
      arguments: { texto: 'alpaca', precioMax: 40 },
    });
    expect(r.isError).toBeFalsy();
    const datos = JSON.parse((r.content as { text: string }[])[0].text);
    expect(datos.productos).toHaveLength(1);
    expect(busqueda.llamadas.at(-1)).toMatchObject({
      correlationId: 'consulta-42',
      filtros: { soloConStock: true, limite: 5 },
    });
    const vigente = await cliente.callTool({
      name: 'obtener_producto',
      arguments: { productoId: CHOMPA },
    });
    expect(JSON.parse((vigente.content as { text: string }[])[0].text)).toMatchObject({
      precio: '59.90',
    });
    await cliente.close();
  });

  it('rechaza argumentos fuera del esquema (limite > 10) sin llamar a las APIs', async () => {
    const cliente = await conectar();
    const antes = busqueda.llamadas.length;
    let rechazado = false;
    try {
      const r = await cliente.callTool({
        name: 'buscar_productos',
        arguments: { texto: 'alpaca', limite: 50 },
      });
      rechazado = Boolean(r.isError);
    } catch {
      rechazado = true;
    }
    expect(rechazado).toBe(true);
    expect(busqueda.llamadas.length).toBe(antes);
    await cliente.close();
  });

  it('GET y DELETE de /mcp responden 405 (sin sesiones) y expone salud y métricas', async () => {
    expect((await request(app).get('/mcp')).status).toBe(405);
    expect((await request(app).delete('/mcp')).status).toBe(405);
    expect((await request(app).get('/salud')).body).toEqual({ estado: 'ok' });
    expect((await request(app).get('/metricas')).text).toContain('mcp_herramientas_total');
  });
});
