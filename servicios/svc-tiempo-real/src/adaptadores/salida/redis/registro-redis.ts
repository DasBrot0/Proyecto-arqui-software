import type { RegistroConexiones } from '../../../dominio/puertos';

// Vencimiento de 2 h, renovado con cada ping (la web lo envía cada 5 min)
export const TTL_CONEXION_SEGUNDOS = 7200;

// Subconjunto de ioredis que usa el registro
export interface ClienteRedisConexiones {
  sadd(clave: string, miembro: string): Promise<number>;
  srem(clave: string, miembro: string): Promise<number>;
  smembers(clave: string): Promise<string[]>;
  expire(clave: string, segundos: number): Promise<number>;
  set(clave: string, valor: string, modo: 'EX', segundos: number): Promise<unknown>;
  get(clave: string): Promise<string | null>;
  del(clave: string): Promise<number>;
}

const claveUsuario = (usuarioId: string) => `ws:usuario:${usuarioId}`;
const claveConexion = (connectionId: string) => `ws:conexion:${connectionId}`;

// Registro de conexiones en Redis (ElastiCache, prefijo `ws:` de un solo dueño). El servicio no
// guarda sockets: las conexiones viven en la WebSocket API y aquí solo se sabe quién es quién.
export class RegistroConexionesRedis implements RegistroConexiones {
  constructor(
    private readonly redis: ClienteRedisConexiones,
    private readonly ttl = TTL_CONEXION_SEGUNDOS,
  ) {}

  async registrar(connectionId: string, usuarioId: string): Promise<void> {
    await this.redis.set(claveConexion(connectionId), usuarioId, 'EX', this.ttl);
    await this.redis.sadd(claveUsuario(usuarioId), connectionId);
    await this.redis.expire(claveUsuario(usuarioId), this.ttl);
  }

  async eliminar(connectionId: string): Promise<void> {
    const usuarioId = await this.redis.get(claveConexion(connectionId));
    if (usuarioId) await this.redis.srem(claveUsuario(usuarioId), connectionId);
    await this.redis.del(claveConexion(connectionId));
  }

  async renovar(connectionId: string): Promise<boolean> {
    const usuarioId = await this.redis.get(claveConexion(connectionId));
    if (!usuarioId) return false;
    await this.redis.expire(claveConexion(connectionId), this.ttl);
    await this.redis.expire(claveUsuario(usuarioId), this.ttl);
    return true;
  }

  // El conjunto puede tener conexiones vencidas: el envío recibe 410 Gone y las limpia
  conexionesDe(usuarioId: string): Promise<string[]> {
    return this.redis.smembers(claveUsuario(usuarioId));
  }
}
