import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type ConverseCommandOutput,
  type Message,
  type Tool,
} from '@aws-sdk/client-bedrock-runtime';
import type {
  LlamadaHerramienta,
  MensajeConversacion,
  RespuestaModelo,
  SolicitudModelo,
} from '../../../dominio/modelo';
import type { ModeloLenguaje } from '../../../dominio/puertos';

// Subconjunto del cliente que usa el adaptador (permite probarlo sin AWS)
export interface ClienteConverse {
  send(
    comando: ConverseCommand,
    opciones?: { abortSignal?: AbortSignal },
  ): Promise<ConverseCommandOutput>;
}

type Documento = NonNullable<NonNullable<Tool['toolSpec']>['inputSchema']>['json'];

// Traduce la conversación neutral del dominio al formato de la API Converse
export function aMensajesConverse(mensajes: MensajeConversacion[]): Message[] {
  return mensajes.map((m): Message => {
    if (m.rol === 'usuario') return { role: 'user', content: [{ text: m.texto }] };
    if (m.rol === 'herramientas') {
      return {
        role: 'user',
        content: m.resultados.map((r) => ({
          toolResult: {
            toolUseId: r.id,
            content: [{ text: r.contenido }],
            status: r.esError ? 'error' : 'success',
          },
        })),
      };
    }
    // El contenido original del modelo (incluidos sus bloques de razonamiento) vuelve sin cambios
    if (Array.isArray(m.crudo)) return { role: 'assistant', content: m.crudo as ContentBlock[] };
    const content: ContentBlock[] = [];
    if (m.texto) content.push({ text: m.texto });
    for (const ll of m.llamadas) {
      content.push({
        toolUse: { toolUseId: ll.id, name: ll.nombre, input: ll.argumentos as Documento },
      });
    }
    return { role: 'assistant', content };
  });
}

// Adaptador de ModeloLenguaje con Amazon Bedrock: modelo Claude por la API Converse con tool use.
// El modelo se configura con BEDROCK_MODELO_ID (en sa-east-1 puede ser un perfil de inferencia
// entre regiones). Credenciales: rol IAM de la tarea con bedrock:InvokeModel solo sobre ese
// modelo, por el endpoint de VPC de bedrock-runtime.
export class ModeloBedrock implements ModeloLenguaje {
  constructor(
    private readonly modeloId: string,
    private readonly cliente: ClienteConverse = new BedrockRuntimeClient({}),
    private readonly maximoTokens = 4096,
  ) {}

  async conversar(s: SolicitudModelo): Promise<RespuestaModelo> {
    // Las herramientas se envían siempre: Converse exige toolConfig si el historial tiene
    // toolUse/toolResult. Al agotar las 5 llamadas, las instrucciones piden la respuesta final.
    const tools = s.herramientas.map(
      (h) =>
        ({
          toolSpec: {
            name: h.nombre,
            description: h.descripcion,
            inputSchema: { json: h.esquema as Documento },
          },
        }) as Tool,
    );
    const salida = await this.cliente.send(
      new ConverseCommand({
        modelId: this.modeloId,
        system: [{ text: s.sistema }],
        messages: aMensajesConverse(s.mensajes),
        ...(tools.length ? { toolConfig: { tools, toolChoice: { auto: {} } } } : {}),
        inferenceConfig: { maxTokens: this.maximoTokens },
      }),
      { abortSignal: s.signal },
    );
    const contenido = salida.output?.message?.content ?? [];
    const texto = contenido
      .map((b) => b.text ?? '')
      .join('')
      .trim();
    const llamadas: LlamadaHerramienta[] = contenido
      .filter((b) => b.toolUse)
      .map((b) => ({
        id: b.toolUse!.toolUseId ?? '',
        nombre: b.toolUse!.name ?? '',
        argumentos: (b.toolUse!.input ?? {}) as Record<string, unknown>,
      }));
    if (salida.stopReason === 'max_tokens' && !llamadas.length && !texto) {
      throw new Error('El modelo agotó los tokens sin responder');
    }
    return {
      texto,
      llamadas,
      crudo: contenido,
      tokensEntrada: salida.usage?.inputTokens ?? 0,
      tokensSalida: salida.usage?.outputTokens ?? 0,
    };
  }
}
