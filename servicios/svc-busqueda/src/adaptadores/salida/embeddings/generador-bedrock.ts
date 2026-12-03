import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { DIMENSIONES_EMBEDDING } from '../../../dominio/embeddings';
import type { GeneradorEmbeddings } from '../../../dominio/puertos';

export const MODELO_TITAN_V2 = 'amazon.titan-embed-text-v2:0';

// Subconjunto del cliente de Bedrock Runtime que usa el adaptador (permite probarlo sin AWS)
export interface ClienteBedrock {
  send(
    comando: InvokeModelCommand,
    opciones?: { abortSignal?: AbortSignal },
  ): Promise<{ body: Uint8Array }>;
}

// Adaptador de GeneradorEmbeddings con Amazon Bedrock, Titan Text Embeddings v2 (1024
// dimensiones, normalizado para similitud coseno). Credenciales: rol IAM de la tarea, con
// bedrock:InvokeModel solo sobre este modelo. Se llega por el endpoint de VPC de bedrock-runtime.
export class GeneradorEmbeddingsBedrock implements GeneradorEmbeddings {
  constructor(
    private readonly modeloId: string = MODELO_TITAN_V2,
    private readonly cliente: ClienteBedrock = new BedrockRuntimeClient({}),
  ) {}

  async generar(texto: string, signal?: AbortSignal): Promise<number[]> {
    const respuesta = await this.cliente.send(
      new InvokeModelCommand({
        modelId: this.modeloId,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
          inputText: texto,
          dimensions: DIMENSIONES_EMBEDDING,
          normalize: true,
        }),
      }),
      { abortSignal: signal },
    );
    const cuerpo = JSON.parse(new TextDecoder().decode(respuesta.body)) as { embedding?: number[] };
    if (!Array.isArray(cuerpo.embedding)) throw new Error('Respuesta de Bedrock sin embedding');
    return cuerpo.embedding;
  }
}
