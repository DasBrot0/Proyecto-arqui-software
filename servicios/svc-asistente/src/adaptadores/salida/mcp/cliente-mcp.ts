import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { DefinicionHerramienta } from '../../../dominio/modelo';
import type { HerramientasCatalogo, SesionHerramientas } from '../../../dominio/puertos';

// Adaptador de HerramientasCatalogo: cliente MCP (Streamable HTTP) de catalogo-mcp
// (CATALOGO_MCP_URL, p. ej. http://catalogo-mcp:9200/mcp). Una sesión por consulta: initialize,
// tools/list y tools/call; el consultaId viaja como X-Correlation-Id.
export class ClienteMcpCatalogo implements HerramientasCatalogo {
  constructor(private readonly url: string) {}

  async abrir(consultaId: string, signal: AbortSignal): Promise<SesionHerramientas> {
    const cliente = new Client({ name: 'svc-asistente', version: '1.0.0' });
    const transporte = new StreamableHTTPClientTransport(new URL(this.url), {
      requestInit: { headers: { 'X-Correlation-Id': consultaId } },
    });
    await cliente.connect(transporte, { signal });
    return {
      async listar(s: AbortSignal): Promise<DefinicionHerramienta[]> {
        const { tools } = await cliente.listTools(undefined, { signal: s });
        return tools.map((t) => ({
          nombre: t.name,
          descripcion: t.description ?? t.title ?? t.name,
          esquema: t.inputSchema as Record<string, unknown>,
        }));
      },
      async llamar(nombre, argumentos, s) {
        const r = await cliente.callTool({ name: nombre, arguments: argumentos }, undefined, {
          signal: s,
        });
        const partes = Array.isArray(r.content)
          ? (r.content as { type: string; text?: string }[])
          : [];
        const contenido = partes
          .filter((p) => p.type === 'text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n');
        return { contenido, esError: Boolean(r.isError) };
      },
      async cerrar() {
        await cliente.close();
      },
    };
  }
}
