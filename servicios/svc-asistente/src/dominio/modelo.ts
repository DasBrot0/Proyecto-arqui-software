// Modelo del agente, independiente del proveedor del modelo (Bedrock) y del protocolo de las
// herramientas (MCP): lo traducen los adaptadores.

export interface DefinicionHerramienta {
  nombre: string;
  descripcion: string;
  esquema: Record<string, unknown>; // JSON Schema de los argumentos (de tools/list)
}

export interface LlamadaHerramienta {
  id: string;
  nombre: string;
  argumentos: Record<string, unknown>;
}

export interface ResultadoHerramienta {
  id: string;
  nombre: string;
  contenido: string; // texto (JSON) devuelto por la herramienta
  esError: boolean;
}

export type MensajeConversacion =
  | { rol: 'usuario'; texto: string }
  // `crudo`: contenido original del proveedor (p. ej. bloques de razonamiento de Bedrock), que
  // debe volver sin cambios en el turno siguiente; el dominio no lo interpreta.
  | { rol: 'asistente'; texto: string; llamadas: LlamadaHerramienta[]; crudo?: unknown }
  | { rol: 'herramientas'; resultados: ResultadoHerramienta[] };

export interface SolicitudModelo {
  sistema: string;
  mensajes: MensajeConversacion[];
  herramientas: DefinicionHerramienta[];
  // false cuando ya se usaron las 5 llamadas: el modelo debe responder sin pedir más
  permitirHerramientas: boolean;
  signal: AbortSignal;
}

export interface RespuestaModelo {
  texto: string;
  llamadas: LlamadaHerramienta[];
  crudo?: unknown;
  tokensEntrada: number;
  tokensSalida: number;
}

export interface ProductoRecomendado {
  productoId: string;
  motivo: string;
}

// Contrato de POST /v1/asistente/consultas (contratos/apis/asistente.v1.yaml)
export interface ResultadoConsulta {
  respuesta: string;
  productos: ProductoRecomendado[];
  herramientasUsadas: string[];
}

export type ResultadoMetrica =
  | 'ok'
  | 'limite'
  | 'tiempo_agotado'
  | 'deshabilitado'
  | 'error_modelo'
  | 'error_herramientas'
  | 'invalida';

export class SolicitudInvalidaError extends Error {}
export class NoAutenticadoError extends Error {}
// 503: ASISTENTE_HABILITADO=false (se apaga en el Cyber Wow, ESC-ASI-05)
export class AsistenteDeshabilitadoError extends Error {}
// 429: más de 10 consultas en el minuto (ESC-ASI-04)
export class LimiteExcedidoError extends Error {}
// 504: el ciclo completo superó los 15 s
export class TiempoAgotadoError extends Error {}
// 503: Amazon Bedrock no responde (ESC-ASI-05)
export class ModeloNoDisponibleError extends Error {}
// 503: catalogo-mcp no responde
export class HerramientasNoDisponiblesError extends Error {}
