import type { RegistroConexiones } from '../../../dominio/puertos';

// Registro en memoria (pruebas y ejecución sin REDIS_URL), misma semántica que Redis
export class RegistroConexionesMemoria implements RegistroConexiones {
  readonly conexiones = new Map<string, string>(); // connectionId → usuarioId

  async registrar(connectionId: string, usuarioId: string): Promise<void> {
    this.conexiones.set(connectionId, usuarioId);
  }

  async eliminar(connectionId: string): Promise<void> {
    this.conexiones.delete(connectionId);
  }

  async renovar(connectionId: string): Promise<boolean> {
    return this.conexiones.has(connectionId);
  }

  async conexionesDe(usuarioId: string): Promise<string[]> {
    return [...this.conexiones].filter(([, u]) => u === usuarioId).map(([c]) => c);
  }
}
