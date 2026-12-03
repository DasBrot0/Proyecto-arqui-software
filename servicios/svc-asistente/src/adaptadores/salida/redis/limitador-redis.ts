import type { LimitadorConsultas } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';

export const LIMITE_POR_MINUTO = 10;
export const VENTANA_SEGUNDOS = 60;

// Subconjunto de ioredis que usa el limitador
export interface ClienteRedisLimite {
  incr(clave: string): Promise<number>;
  expire(clave: string, segundos: number): Promise<number>;
}

// Límite por usuario (ESC-ASI-04): contador `asi:limite:{usuarioId}` con INCR y EXPIRE de 60 s
// (ventana fija). La consulta 11 del minuto se rechaza. Si Redis falla, se permite la consulta y
// se registra (fail-open): el límite protege el costo, no la integridad.
export class LimitadorRedis implements LimitadorConsultas {
  constructor(
    private readonly redis: ClienteRedisLimite,
    private readonly limite = LIMITE_POR_MINUTO,
    private readonly alFallar: () => void = () => {},
  ) {}

  async permitir(usuarioId: string): Promise<boolean> {
    const clave = `asi:limite:${usuarioId}`;
    try {
      const n = await this.redis.incr(clave);
      if (n === 1) await this.redis.expire(clave, VENTANA_SEGUNDOS);
      return n <= this.limite;
    } catch (err) {
      this.alFallar();
      log('warn', 'Redis no disponible: se permite la consulta sin límite', { error: String(err) });
      return true;
    }
  }
}

// Limitador en memoria (pruebas y ejecución sin REDIS_URL), misma semántica
export class LimitadorMemoria implements LimitadorConsultas {
  private readonly contadores = new Map<string, { n: number; vence: number }>();

  constructor(
    private readonly limite = LIMITE_POR_MINUTO,
    private readonly ahora: () => number = Date.now,
  ) {}

  async permitir(usuarioId: string): Promise<boolean> {
    const t = this.ahora();
    const actual = this.contadores.get(usuarioId);
    const c = actual && actual.vence > t ? actual : { n: 0, vence: t + VENTANA_SEGUNDOS * 1000 };
    c.n++;
    this.contadores.set(usuarioId, c);
    return c.n <= this.limite;
  }
}
