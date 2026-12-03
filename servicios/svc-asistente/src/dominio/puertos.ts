import type { DefinicionHerramienta, RespuestaModelo, SolicitudModelo } from './modelo';

// Puertos del dominio (10.3): el agente no conoce Bedrock, MCP, HTTP ni Redis.

// Modelo de lenguaje: adaptadores Amazon Bedrock (Converse con tool use) y simulado determinista
// (MODELO_LENGUAJE=simulado|bedrock).
export interface ModeloLenguaje {
  conversar(solicitud: SolicitudModelo): Promise<RespuestaModelo>;
}

// Herramientas del catálogo, descubiertas en ejecución (tools/list): adaptador cliente MCP.
export interface SesionHerramientas {
  listar(signal: AbortSignal): Promise<DefinicionHerramienta[]>;
  llamar(
    nombre: string,
    argumentos: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ contenido: string; esError: boolean }>;
  cerrar(): Promise<void>;
}

export interface HerramientasCatalogo {
  // consultaId viaja como correlationId a catalogo-mcp y de ahí a las APIs internas
  abrir(consultaId: string, signal: AbortSignal): Promise<SesionHerramientas>;
}

// Vigencia de productos: lote POST /v1/precios-stock/consultas directo a svc-catalogo.
// Devuelve los productoId que existen y están activos.
export interface CatalogoVigente {
  vigentes(productoIds: string[], consultaId: string, signal?: AbortSignal): Promise<Set<string>>;
}

// Límite por usuario: 10 consultas por minuto (Redis asi:limite:{usuarioId}).
export interface LimitadorConsultas {
  permitir(usuarioId: string): Promise<boolean>;
}
