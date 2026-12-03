import { SolicitudInvalidaError } from './errores';

// Los montos se guardan en céntimos enteros (ADR-PAG-03); en los contratos viajan como cadena
// decimal con hasta 2 decimales ("123.40").
const MONTO = /^\d+(\.\d{1,2})?$/;
export const MONEDA = 'PEN' as const;

export function aCentimos(monto: unknown): number {
  if (typeof monto !== 'string' || !MONTO.test(monto)) {
    throw new SolicitudInvalidaError(`Monto inválido: ${String(monto)}`);
  }
  const [enteros, decimales = ''] = monto.split('.');
  const centimos = Number(enteros) * 100 + Number(decimales.padEnd(2, '0'));
  if (!Number.isSafeInteger(centimos)) {
    throw new SolicitudInvalidaError(`Monto fuera de rango: ${monto}`);
  }
  return centimos;
}

export function aMonto(centimos: number): string {
  const signo = centimos < 0 ? '-' : '';
  const absoluto = Math.abs(centimos);
  return `${signo}${Math.floor(absoluto / 100)}.${String(absoluto % 100).padStart(2, '0')}`;
}

// Comisión redondeada al céntimo más cercano.
export function calcularComision(centimos: number, tasa: number): number {
  return Math.round(centimos * tasa);
}
