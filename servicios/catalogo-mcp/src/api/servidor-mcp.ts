import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HerramientasCatalogo, LIMITE_MAXIMO } from '../dominio/herramientas';
import { log } from '../observabilidad/log';
import { contarHerramienta } from '../observabilidad/metricas';

export const NOMBRE_SERVIDOR = 'qhatu-catalogo';

// Respuesta MCP: el resultado va como texto JSON (lo que lee el modelo) y como structuredContent
const resultado = (datos: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(datos) }],
  structuredContent: datos as Record<string, unknown>,
});

const fallo = (mensaje: string) => ({
  content: [{ type: 'text' as const, text: mensaje }],
  isError: true,
});

// Todas las herramientas son de solo lectura (annotations.readOnlyHint) y sobre datos públicos.
// El SDK valida los argumentos contra el JSON Schema (generado desde zod) antes de llamar al
// handler: limite <= 10 y precios >= 0 (control "Argumentos validados" de 8.4).
export function crearServidorMcp(herramientas: HerramientasCatalogo, version = '1.0.0') {
  const servidor = new McpServer({ name: NOMBRE_SERVIDOR, version });
  const soloLectura = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

  const ejecutar = async (nombre: string, fn: () => Promise<object>) => {
    const inicio = Date.now();
    try {
      const datos = await fn();
      contarHerramienta(nombre, 'ok');
      log('info', 'Herramienta ejecutada', { herramienta: nombre, ms: Date.now() - inicio });
      return resultado(datos);
    } catch (err) {
      contarHerramienta(nombre, 'error');
      log('warn', 'Herramienta con error', { herramienta: nombre, error: String(err) });
      return fallo(err instanceof Error ? err.message : String(err));
    }
  };

  servidor.registerTool(
    'buscar_productos',
    {
      title: 'Buscar productos',
      description:
        'Busca productos del catálogo público de Qhatu por significado y palabras (búsqueda ' +
        'híbrida), con filtros opcionales de categoría y precio en soles. Devuelve productoId, ' +
        'título, precio del índice y estado. Usa obtener_producto para el precio vigente.',
      inputSchema: {
        texto: z.string().min(1).max(100).describe('Qué busca el comprador'),
        categoriaId: z.string().max(64).optional().describe('Id de listar_categorias'),
        precioMin: z.number().min(0).optional().describe('Precio mínimo en soles'),
        precioMax: z.number().min(0).optional().describe('Precio máximo en soles'),
        soloConStock: z.boolean().default(true).describe('Solo productos disponibles'),
        limite: z.number().int().min(1).max(LIMITE_MAXIMO).default(5),
      },
      annotations: soloLectura,
    },
    async (args) =>
      ejecutar('buscar_productos', () =>
        herramientas.buscarProductos({
          texto: args.texto,
          categoriaId: args.categoriaId,
          precioMin: args.precioMin,
          precioMax: args.precioMax,
          soloConStock: args.soloConStock ?? true,
          limite: args.limite ?? 5,
        }),
      ),
  );

  servidor.registerTool(
    'obtener_producto',
    {
      title: 'Obtener precio y stock vigentes',
      description:
        'Precio, moneda, stock disponible y estado vigentes de un producto, leídos de la fuente ' +
        'de verdad del catálogo (no del índice de búsqueda).',
      inputSchema: { productoId: z.string().uuid() },
      annotations: soloLectura,
    },
    async ({ productoId }) =>
      ejecutar('obtener_producto', () => herramientas.obtenerProducto(productoId)),
  );

  servidor.registerTool(
    'productos_similares',
    {
      title: 'Productos similares',
      description: 'Productos parecidos a uno dado (por embedding), sin incluirlo a él mismo.',
      inputSchema: {
        productoId: z.string().uuid(),
        limite: z.number().int().min(1).max(LIMITE_MAXIMO).default(5),
      },
      annotations: soloLectura,
    },
    async ({ productoId, limite }) =>
      ejecutar('productos_similares', () =>
        herramientas.productosSimilares(productoId, limite ?? 5),
      ),
  );

  servidor.registerTool(
    'listar_categorias',
    {
      title: 'Listar categorías',
      description: 'Categorías del catálogo (id, nombre y categoría padre) para orientar filtros.',
      inputSchema: {},
      annotations: soloLectura,
    },
    async () => ejecutar('listar_categorias', () => herramientas.listarCategorias()),
  );

  return servidor;
}
