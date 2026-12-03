import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ClienteMcpCatalogo } from '../../src/adaptadores/salida/mcp/cliente-mcp';
import {
  aMensajesConverse,
  ModeloBedrock,
  type ClienteConverse,
} from '../../src/adaptadores/salida/modelo/modelo-bedrock';
import { LimitadorRedis } from '../../src/adaptadores/salida/redis/limitador-redis';
import { ClienteCatalogoVigente } from '../../src/adaptadores/salida/rest/catalogo-vigente';
import { CHOMPA } from '../dobles';

describe('ModeloBedrock (API Converse con tool use, cliente simulado)', () => {
  it('envía herramientas y sistema, y devuelve las llamadas pedidas por el modelo', async () => {
    const send = vi.fn(async () => ({
      output: {
        message: {
          role: 'assistant',
          content: [
            { text: 'Busco…' },
            { toolUse: { toolUseId: 't1', name: 'buscar_productos', input: { texto: 'chompa' } } },
          ],
        },
      },
      stopReason: 'tool_use',
      usage: { inputTokens: 100, outputTokens: 20 },
    }));
    const modelo = new ModeloBedrock('anthropic.claude-opus-5-5', {
      send,
    } as unknown as ClienteConverse);
    const r = await modelo.conversar({
      sistema: 'reglas',
      mensajes: [{ rol: 'usuario', texto: 'chompa' }],
      herramientas: [{ nombre: 'buscar_productos', descripcion: 'd', esquema: { type: 'object' } }],
      permitirHerramientas: true,
      signal: new AbortController().signal,
    });
    expect(r.llamadas).toEqual([
      { id: 't1', nombre: 'buscar_productos', argumentos: { texto: 'chompa' } },
    ]);
    expect(r.tokensEntrada).toBe(100);
    const entrada = (send.mock.calls[0] as unknown[])[0] as { input: Record<string, any> };
    expect(entrada.input.modelId).toBe('anthropic.claude-opus-5-5');
    expect(entrada.input.system).toEqual([{ text: 'reglas' }]);
    expect(entrada.input.toolConfig.tools[0].toolSpec.name).toBe('buscar_productos');
    expect(entrada.input.inferenceConfig).not.toHaveProperty('temperature');
  });

  it('traduce resultados de herramientas y reenvía sin cambios el contenido del asistente', () => {
    const crudo = [
      { reasoningContent: { reasoningText: { text: '' } } },
      { toolUse: { toolUseId: 't1' } },
    ];
    const mensajes = aMensajesConverse([
      { rol: 'usuario', texto: 'hola' },
      { rol: 'asistente', texto: '', llamadas: [], crudo },
      {
        rol: 'herramientas',
        resultados: [{ id: 't1', nombre: 'n', contenido: '{}', esError: true }],
      },
    ]);
    expect(mensajes[1]).toEqual({ role: 'assistant', content: crudo });
    expect(mensajes[2].content?.[0]).toEqual({
      toolResult: { toolUseId: 't1', content: [{ text: '{}' }], status: 'error' },
    });
  });
});

describe('LimitadorRedis (asi:limite:{usuarioId})', () => {
  it('INCR + EXPIRE de 60 s en la primera; rechaza la 11', async () => {
    let n = 0;
    const redis = { incr: vi.fn(async () => ++n), expire: vi.fn(async () => 1) };
    const limitador = new LimitadorRedis(redis);
    const resultados = [];
    for (let i = 0; i < 11; i++) resultados.push(await limitador.permitir('u1'));
    expect(resultados.filter(Boolean)).toHaveLength(10);
    expect(resultados[10]).toBe(false);
    expect(redis.incr).toHaveBeenCalledWith('asi:limite:u1');
    expect(redis.expire).toHaveBeenCalledTimes(1);
    expect(redis.expire).toHaveBeenCalledWith('asi:limite:u1', 60);
  });

  it('si Redis falla deja pasar (fail-open) y lo registra', async () => {
    const alFallar = vi.fn();
    const limitador = new LimitadorRedis(
      { incr: async () => Promise.reject(new Error('ECONNREFUSED')), expire: async () => 0 },
      10,
      alFallar,
    );
    expect(await limitador.permitir('u1')).toBe(true);
    expect(alFallar).toHaveBeenCalled();
  });
});

describe('ClienteCatalogoVigente', () => {
  it('consulta el lote y considera vigentes solo los activos', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            items: [
              { productoId: CHOMPA, estado: 'agotado' },
              { productoId: '22222222-2222-4222-8222-222222222222', estado: 'no_disponible' },
            ],
          }),
        ),
    );
    const c = new ClienteCatalogoVigente(
      'http://catalogo',
      1000,
      fetchFn as unknown as typeof fetch,
    );
    expect([...(await c.vigentes([CHOMPA], 'consulta-1'))]).toEqual([CHOMPA]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://catalogo/v1/precios-stock/consultas');
    expect((init.headers as Record<string, string>)['X-Correlation-Id']).toBe('consulta-1');
    const caido = new ClienteCatalogoVigente(
      'http://c',
      1000,
      (async () => new Response('', { status: 500 })) as unknown as typeof fetch,
    );
    await expect(caido.vigentes([CHOMPA], 'c')).rejects.toThrow('500');
  });
});

describe('ClienteMcpCatalogo contra un servidor MCP real (Streamable HTTP)', () => {
  it('descubre herramientas, las llama y propaga el consultaId', async () => {
    const correlaciones: string[] = [];
    const app = express();
    app.use(express.json());
    app.post('/mcp', async (req, res) => {
      correlaciones.push(String(req.header('X-Correlation-Id')));
      const servidor = new McpServer({ name: 'prueba', version: '1.0.0' });
      servidor.registerTool(
        'buscar_productos',
        { description: 'Busca', inputSchema: { texto: z.string() } },
        async ({ texto }) => ({ content: [{ type: 'text', text: JSON.stringify({ texto }) }] }),
      );
      const transporte = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => void transporte.close());
      await servidor.connect(transporte);
      await transporte.handleRequest(req, res, req.body);
    });
    const http: Server = app.listen(0);
    await new Promise((r) => http.once('listening', r));
    try {
      const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
      const signal = new AbortController().signal;
      const sesion = await new ClienteMcpCatalogo(url).abrir('consulta-7', signal);
      const defs = await sesion.listar(signal);
      expect(defs.map((d) => d.nombre)).toEqual(['buscar_productos']);
      expect(defs[0].esquema).toMatchObject({ type: 'object' });
      expect(await sesion.llamar('buscar_productos', { texto: 'chompa' }, signal)).toEqual({
        contenido: '{"texto":"chompa"}',
        esError: false,
      });
      await sesion.cerrar();
      expect(correlaciones.every((c) => c === 'consulta-7')).toBe(true);
    } finally {
      await new Promise((r) => http.close(r));
    }
  });
});
