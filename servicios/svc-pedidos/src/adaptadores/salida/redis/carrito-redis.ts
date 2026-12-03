import { MAXIMO_ITEMS_CARRITO } from '../../../dominio/casos-uso/carrito';
import { SolicitudInvalidaError } from '../../../dominio/errores';
import type Redis from 'ioredis';
import type { ItemCarrito, RepositorioCarrito } from '../../../dominio/puertos';

// Carrito como hash de Redis (ADR-PED-03): clave `ped:carrito:<compradorId>`, campo = productoId,
// valor = cantidad. Se conserva entre sesiones y expira tras 30 días sin cambios.
export const PREFIJO_CARRITO = 'ped:carrito:';
export const TTL_CARRITO_SEGUNDOS = 30 * 24 * 3600;

type ClienteRedis = Pick<Redis, 'hgetall' | 'eval' | 'hdel' | 'del'>;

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
    const guardado = await this.redis.eval(
      `if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 and redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
       redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
       redis.call('EXPIRE', KEYS[1], ARGV[4])
       return 1`,
      1,
      this.clave(compradorId),
      productoId,
      cantidad,
      MAXIMO_ITEMS_CARRITO,
      TTL_CARRITO_SEGUNDOS,
    );
    if (guardado !== 1)
      throw new SolicitudInvalidaError('Se alcanzó el límite de productos del carrito');
  }

  async quitar(compradorId: string, productoId: string): Promise<void> {
    await this.redis.hdel(this.clave(compradorId), productoId);
  }

  async vaciar(compradorId: string): Promise<void> {
    await this.redis.del(this.clave(compradorId));
  }
}
