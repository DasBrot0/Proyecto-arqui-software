import { createHash } from 'node:crypto';
import type Redis from 'ioredis';
import type { ResultadoBusqueda } from '../../../dominio/busqueda';
import type { CacheResultados } from '../../../dominio/puertos';
import { log } from '../../../observabilidad/log';

// Nivel 2 de la degradación en cascada (ESC-CAT-01; docs/busqueda/README.md): cada resultado
// completo de OpenSearch se guarda como «última copia buena» durante 30 minutos. Si OpenSearch cae,
// la misma búsqueda se responde con esa copia (modo `cache`). Precio y stock pueden haber cambiado,
// pero el checkout siempre los vuelve a consultar en svc-catalogo (ESC-PED-05).
export const TTL_COPIA_SEGUNDOS = 30 * 60;
export const TIMEOUT_REDIS_MS = 50;

// La clave legible (JSON de la consulta) puede ser larga: se guarda su hash
const claveRedis = (clave: string) =>
  `busq:resultado:${createHash('sha256').update(clave).digest('hex').slice(0, 32)}`;

interface Copia {
  resultado: ResultadoBusqueda;
  guardadoEn: string;
}

function conTimeout<T>(promesa: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolver, rechazar) => {
    const t = setTimeout(() => rechazar(new Error(`Redis no respondió en ${ms} ms`)), ms);
    promesa.then(
      (v) => {
        clearTimeout(t);
        resolver(v);
      },
      (e) => {
        clearTimeout(t);
        rechazar(e);
      },
    );
  });
}

type ClienteRedis = Pick<Redis, 'get' | 'set'>;

// Redis (ElastiCache en AWS). Nunca lanza: si Redis falla, la cascada sigue al nivel 3.
export class CacheResultadosRedis implements CacheResultados {
  constructor(
    private readonly redis: ClienteRedis,
    private readonly ttlSegundos = TTL_COPIA_SEGUNDOS,
    private readonly timeoutMs = TIMEOUT_REDIS_MS,
  ) {}

  async obtener(clave: string): Promise<Copia | null> {
    try {
      const valor = await conTimeout(this.redis.get(claveRedis(clave)), this.timeoutMs);
      return valor ? (JSON.parse(valor) as Copia) : null;
    } catch (err) {
      log('warn', 'Caché de resultados no disponible', { error: String(err) });
      return null;
    }
  }

  async guardar(clave: string, resultado: ResultadoBusqueda): Promise<void> {
    const copia: Copia = { resultado, guardadoEn: new Date().toISOString() };
    try {
      await conTimeout(
        this.redis.set(claveRedis(clave), JSON.stringify(copia), 'EX', this.ttlSegundos),
        this.timeoutMs,
      );
    } catch (err) {
      log('warn', 'No se pudo guardar la copia del resultado', { error: String(err) });
    }
  }
}

// En memoria (pruebas, y local sin REDIS_URL). Acotada para no crecer sin límite: al llenarse
// descarta la entrada más antigua.
export class CacheResultadosMemoria implements CacheResultados {
  private readonly copias = new Map<string, Copia & { vence: number }>();

  constructor(
    private readonly ttlSegundos = TTL_COPIA_SEGUNDOS,
    private readonly maximo = 500,
    private readonly ahora: () => number = Date.now,
  ) {}

  async obtener(clave: string): Promise<Copia | null> {
    const copia = this.copias.get(clave);
    if (!copia) return null;
    if (copia.vence <= this.ahora()) {
      this.copias.delete(clave);
      return null;
    }
    return { resultado: structuredClone(copia.resultado), guardadoEn: copia.guardadoEn };
  }

  async guardar(clave: string, resultado: ResultadoBusqueda): Promise<void> {
    this.copias.delete(clave);
    if (this.copias.size >= this.maximo) {
      this.copias.delete(this.copias.keys().next().value as string);
    }
    this.copias.set(clave, {
      resultado: structuredClone(resultado),
      guardadoEn: new Date(this.ahora()).toISOString(),
      vence: this.ahora() + this.ttlSegundos * 1000,
    });
  }
}
