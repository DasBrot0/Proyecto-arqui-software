import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { AvisosTiempoReal } from '../../../dominio/avisos';
import type { CanalTiempoReal, MensajeTiempoReal } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';

// Adaptador local de CanalTiempoReal para docker compose (CANAL_TIEMPO_REAL=local): un servidor
// `ws` en el puerto 3010 hace el papel de la API Gateway WebSocket API. Al conectarse
// (ws://localhost:3010/?usuarioId=<uuid>) se registra la conexión con los mismos casos de uso
// ($connect), `{"accion":"ping"}` renueva el vencimiento y al cerrar se borra ($disconnect).
// Mantiene los sockets en memoria, por eso es solo para local (una tarea).
// ESC-TRE-03 (seguridad, ADR-TRE-01): sin identidad válida, la conexión se cierra con 4401.
export class CanalLocal implements CanalTiempoReal {
  private readonly sockets = new Map<string, WebSocket>();
  private servidor?: WebSocketServer;

  async enviar(
    connectionId: string,
    mensaje: MensajeTiempoReal,
  ): Promise<'enviado' | 'desconectada'> {
    const socket = this.sockets.get(connectionId);
    if (!socket || socket.readyState !== WebSocket.OPEN) return 'desconectada';
    socket.send(JSON.stringify(mensaje));
    return 'enviado';
  }

  iniciar(puerto: number, avisos: AvisosTiempoReal): Promise<WebSocketServer> {
    const servidor = new WebSocketServer({ port: puerto });
    this.servidor = servidor;
    servidor.on('connection', (socket: WebSocket, req: IncomingMessage) => {
      void this.alConectar(socket, req, avisos);
    });
    return new Promise((resolver) => servidor.once('listening', () => resolver(servidor)));
  }

  private async alConectar(socket: WebSocket, req: IncomingMessage, avisos: AvisosTiempoReal) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const connectionId = randomUUID();
    try {
      await avisos.conectar(connectionId, {
        token: url.searchParams.get('token') ?? undefined,
        usuarioId: url.searchParams.get('usuarioId') ?? undefined,
      });
    } catch (err) {
      log('warn', 'Conexión WebSocket local rechazada', { error: String(err) });
      socket.close(4401, 'No autorizado');
      return;
    }
    this.sockets.set(connectionId, socket);
    socket.send(
      JSON.stringify({
        tipo: 'Conectado',
        datos: { connectionId },
        ocurridoEn: new Date().toISOString(),
      }),
    );
    socket.on('message', (datos) => {
      let accion: unknown;
      try {
        accion = (JSON.parse(String(datos)) as { accion?: unknown }).accion;
      } catch {
        return;
      }
      if (accion === 'ping') {
        void avisos
          .ping(connectionId)
          .then(() =>
            socket.send(
              JSON.stringify({ tipo: 'pong', datos: {}, ocurridoEn: new Date().toISOString() }),
            ),
          );
      }
    });
    socket.on('close', () => {
      this.sockets.delete(connectionId);
      void avisos.desconectar(connectionId).catch(() => {});
    });
  }

  async detener(): Promise<void> {
    for (const s of this.sockets.values()) s.terminate();
    await new Promise<void>((r) => (this.servidor ? this.servidor.close(() => r()) : r()));
  }
}
