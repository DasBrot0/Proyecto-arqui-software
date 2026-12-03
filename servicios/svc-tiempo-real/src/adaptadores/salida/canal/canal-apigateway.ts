import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import type { CanalTiempoReal, MensajeTiempoReal } from '../../../dominio/puertos';

// Subconjunto del cliente que usa el adaptador (permite probarlo sin AWS)
export interface ClienteConexiones {
  send(comando: PostToConnectionCommand): Promise<unknown>;
}

// Adaptador de CanalTiempoReal con la API de administración de conexiones de la API Gateway
// WebSocket API: POST @connections/{connectionId} (APIGW_ENDPOINT_CONEXIONES, p. ej.
// https://{api-id}.execute-api.sa-east-1.amazonaws.com/{stage}). Rol de la tarea con
// execute-api:ManageConnections solo sobre esa API. 410 Gone → la conexión ya no existe.
export class CanalApiGateway implements CanalTiempoReal {
  private readonly cliente: ClienteConexiones;

  constructor(endpoint: string, cliente?: ClienteConexiones) {
    this.cliente = cliente ?? new ApiGatewayManagementApiClient({ endpoint });
  }

  async enviar(
    connectionId: string,
    mensaje: MensajeTiempoReal,
  ): Promise<'enviado' | 'desconectada'> {
    try {
      await this.cliente.send(
        new PostToConnectionCommand({
          ConnectionId: connectionId,
          Data: new TextEncoder().encode(JSON.stringify(mensaje)),
        }),
      );
      return 'enviado';
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.name === 'GoneException' || e.$metadata?.httpStatusCode === 410) return 'desconectada';
      throw err;
    }
  }
}
