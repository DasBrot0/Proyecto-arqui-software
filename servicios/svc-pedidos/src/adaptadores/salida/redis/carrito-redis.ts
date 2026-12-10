import { MAXIMO_ITEMS_CARRITO } from '../../../dominio/casos-uso/carrito';
import { SolicitudInvalidaError } from '../../../dominio/errores';
import type Redis from 'ioredis';
import type { ItemCarrito, RepositorioCarrito } from '../../../dominio/puertos';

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
       redis.call('DEL', KEYS[1] .. ':deshacer:' .. ARGV[1])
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
    await this.redis.eval(
      `local cantidad = redis.call('HGET', KEYS[1], ARGV[1])
       if cantidad then
         redis.call('SET', KEYS[2], cantidad, 'EX', 10)
         redis.call('HDEL', KEYS[1], ARGV[1])
       end
       return 1`,
      2,
      this.clave(compradorId),
      this.clave(compradorId) + ':deshacer:' + productoId,
      productoId,
    );
  }

  async deshacer(compradorId: string, productoId: string): Promise<boolean> {
    const resultado = await this.redis.eval(
      `local cantidad = redis.call('GET', KEYS[2])
       if not cantidad or redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then return 0 end
       if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
       redis.call('HSET', KEYS[1], ARGV[1], cantidad)
       redis.call('EXPIRE', KEYS[1], ARGV[3])
       redis.call('DEL', KEYS[2])
       return 1`,
      2,
      this.clave(compradorId),
      this.clave(compradorId) + ':deshacer:' + productoId,
      productoId,
      MAXIMO_ITEMS_CARRITO,
      TTL_CARRITO_SEGUNDOS,
    );
    return resultado === 1;
  }

  async vaciar(compradorId: string): Promise<void> {
    await this.redis.del(this.clave(compradorId));
  }
}
