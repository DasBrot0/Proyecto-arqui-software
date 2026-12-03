import { ErrorProveedor } from '../dominio/mensaje';

// Políticas de resiliencia que el ambassador aplica a cada llamada saliente.
// ESC-PED-02 · patrón Ambassador (8.1) · DEC-36: timeout, reintentos, límite de tasa, idempotencia.

export function conTimeout<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let temporizador: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(
      () => rechazar(new ErrorProveedor(`Sin respuesta del proveedor en ${ms} ms`, true)),
      ms,
    );
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

export interface OpcionesReintento {
  intentos: number; // total de intentos (1 = sin reintentos)
  esperaBaseMs: number;
  esperaMaximaMs: number;
  alReintentar?: (intento: number, err: unknown) => void;
}

const esReintentable = (err: unknown) => !(err instanceof ErrorProveedor) || err.reintentable;

// Reintentos con espera exponencial y jitter completo: espera = aleatorio(0, min(max, base·2^n)).
export async function conReintentos<T>(fn: () => Promise<T>, o: OpcionesReintento): Promise<T> {
  let ultimo: unknown;
  for (let intento = 1; intento <= o.intentos; intento++) {
    try {
      return await fn();
    } catch (err) {
      ultimo = err;
      if (!esReintentable(err) || intento === o.intentos) break;
      o.alReintentar?.(intento, err);
      const tope = Math.min(o.esperaMaximaMs, o.esperaBaseMs * 2 ** (intento - 1));
      await new Promise((r) => setTimeout(r, Math.random() * tope));
    }
  }
  throw ultimo;
}

export class LimiteTasaError extends Error {
  constructor(readonly reintentarEnSegundos: number) {
    super('Límite de tasa del proveedor alcanzado');
  }
}

// Cubeta de fichas por proveedor: respeta la cuota de mensajes por segundo del proveedor.
// Si no hay ficha se responde 429 con Retry-After y el worker reintenta desde su cola.
export class LimitadorTasa {
  private fichas: number;
  private ultimaRecarga: number;

  constructor(
    private readonly capacidad: number,
    private readonly porSegundo: number,
    private readonly ahora: () => number = Date.now,
  ) {
    this.fichas = capacidad;
    this.ultimaRecarga = ahora();
  }

  tomar(): void {
    const t = this.ahora();
    this.fichas = Math.min(
      this.capacidad,
      this.fichas + ((t - this.ultimaRecarga) / 1000) * this.porSegundo,
    );
    this.ultimaRecarga = t;
    if (this.fichas < 1) {
      throw new LimiteTasaError(Math.max(1, Math.ceil((1 - this.fichas) / this.porSegundo)));
    }
    this.fichas -= 1;
  }
}

// Recuerda las claves de idempotencia recientes: un reintento del worker no duplica el mensaje.
export class CacheIdempotencia<T> {
  private readonly entradas = new Map<string, { valor: T; expira: number }>();

  constructor(
    private readonly ttlMs = 24 * 3600 * 1000,
    private readonly maximo = 10000,
    private readonly ahora: () => number = Date.now,
  ) {}

  obtener(clave: string): T | undefined {
    const e = this.entradas.get(clave);
    if (!e) return undefined;
    if (e.expira < this.ahora()) {
      this.entradas.delete(clave);
      return undefined;
    }
    return e.valor;
  }

  guardar(clave: string, valor: T): void {
    if (this.entradas.size >= this.maximo) {
      const masAntigua = this.entradas.keys().next().value;
      if (masAntigua !== undefined) this.entradas.delete(masAntigua);
    }
    this.entradas.set(clave, { valor, expira: this.ahora() + this.ttlMs });
  }
}
