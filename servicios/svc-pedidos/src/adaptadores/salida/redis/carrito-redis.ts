import type Redis from 'ioredis';
import type { ItemCarrito, RepositorioCarrito } from '../../../dominio/puertos';

// Carrito como hash de Redis (ADR-PED-03): clave `ped:carrito:<compradorId>`, campo = productoId,
// valor = cantidad. Se conserva entre sesiones y expira tras 30 días sin cambios.
export const PREFIJO_CARRITO = 'ped:carrito:';
export const TTL_CARRITO_SEGUNDOS = 30 * 24 * 3600;

type ClienteRedis = Pick<Redis, 'hgetall' | 'hset' | 'hdel' | 'del' | 'expire'>;

export class CarritoRedis implements RepositorioCarrito {
  constructor(private readonly redis: ClienteRedis) {}

  private clave(compradorId: string): string {
    return PREFIJO_CARRITO + compradorId;
  }

  async obtener(compradorId: string): Promise<ItemCarrito[]> {
    const hash = await this.redis.hgetall(this.clave(compradorId));
    return Object.entries(hash).map(([productoId, cantidad]) => ({
      productoId,
      cantidad: Number(cantidad),
    }));
  }

  async poner(compradorId: string, productoId: string, cantidad: number): Promise<void> {
    await this.redis.hset(this.clave(compradorId), productoId, String(cantidad));
    await this.redis.expire(this.clave(compradorId), TTL_CARRITO_SEGUNDOS);
  }

  async quitar(compradorId: string, productoId: string): Promise<void> {
    await this.redis.hdel(this.clave(compradorId), productoId);
  }

  async vaciar(compradorId: string): Promise<void> {
    await this.redis.del(this.clave(compradorId));
  }
}
