import { randomUUID } from 'node:crypto';
import type { Asiento, Movimiento, TipoAsiento } from './modelo';

// Cuentas del libro mayor (ADR-PAG-03). Convención: un monto positivo aumenta el saldo de la cuenta.
export const CUENTA_PASARELA = 'pasarela'; // contrapartida del dinero cobrado por la pasarela
export const CUENTA_CUSTODIA = 'custodia'; // dinero retenido del comprador
export const CUENTA_COMISIONES = 'comisiones'; // ingreso de Qhatu
export const CUENTA_REEMBOLSOS = 'reembolsos'; // dinero devuelto a compradores
export const CUENTA_TRANSFERENCIAS = 'transferencias'; // órdenes de transferencia a vendedores

const PREFIJO_VENDEDOR = 'vendedor:';

export function cuentaVendedor(vendedorId: string): string {
  return PREFIJO_VENDEDOR + vendedorId;
}

export function vendedorDeCuenta(cuenta: string): string {
  return cuenta.slice(PREFIJO_VENDEDOR.length);
}

export class AsientoDescuadradoError extends Error {}

// Un asiento tiene al menos dos movimientos y suma cero; nada se sobrescribe, un error se corrige
// con otro asiento.
export function crearAsiento(
  tipo: TipoAsiento,
  referencia: string,
  movimientos: Movimiento[],
  ahora: Date = new Date(),
): Asiento {
  const utiles = movimientos.filter((m) => m.montoCentimos !== 0);
  const suma = utiles.reduce((total, m) => total + m.montoCentimos, 0);
  if (utiles.length < 2 || suma !== 0) {
    throw new AsientoDescuadradoError(`Asiento ${tipo} descuadrado (suma ${suma})`);
  }
  if (utiles.some((m) => !Number.isSafeInteger(m.montoCentimos))) {
    throw new AsientoDescuadradoError(`Asiento ${tipo} con montos no enteros`);
  }
  return { id: randomUUID(), tipo, referencia, movimientos: utiles, creadoEn: ahora };
}
