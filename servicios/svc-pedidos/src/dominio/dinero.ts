// Montos en céntimos enteros dentro del servicio (ADR-PED-04); en los contratos viajan como
// cadena decimal con 2 decimales ("59.90").
const MONTO = /^\d+(\.\d{1,2})?$/;

export function aCentimos(monto: string | number): number {
  const texto = typeof monto === 'number' ? monto.toFixed(2) : monto;
  if (!MONTO.test(texto)) throw new RangeError(`Monto inválido: ${texto}`);
  const [enteros, decimales = ''] = texto.split('.');
  return Number(enteros) * 100 + Number(decimales.padEnd(2, '0'));
}

export function aSoles(centimos: number): string {
  if (!Number.isInteger(centimos) || centimos < 0) {
    throw new RangeError(`Céntimos inválidos: ${centimos}`);
  }
  return `${Math.floor(centimos / 100)}.${String(centimos % 100).padStart(2, '0')}`;
}
