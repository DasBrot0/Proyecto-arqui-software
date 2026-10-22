import { describe, expect, it } from 'vitest';
import {
  aItemPrecioStock,
  determinarEstado,
  formatearPrecio,
  MAXIMO_PRODUCTOS_POR_CONSULTA,
  SolicitudInvalidaError,
  validarProductoIds,
} from '../../src/dominio/precio-stock';

const ID = '11111111-1111-4111-8111-111111111111';

describe('determinarEstado', () => {
  it('marca como disponible un producto activo con stock', () => {
    expect(determinarEstado({ activo: true, stock: 5 })).toBe('disponible');
  });

  it('marca como agotado un producto activo sin stock', () => {
    expect(determinarEstado({ activo: true, stock: 0 })).toBe('agotado');
  });

  it('marca como no disponible un producto inactivo aunque tenga stock', () => {
    expect(determinarEstado({ activo: false, stock: 10 })).toBe('no_disponible');
  });
});

describe('formatearPrecio', () => {
  it('devuelve el monto con 2 decimales', () => {
    expect(formatearPrecio(59.9)).toBe('59.90');
    expect(formatearPrecio(120)).toBe('120.00');
  });

  it('rechaza precios negativos o no numéricos', () => {
    expect(() => formatearPrecio(-1)).toThrow(RangeError);
    expect(() => formatearPrecio(Number.NaN)).toThrow(RangeError);
  });
});

describe('validarProductoIds', () => {
  it('acepta una lista de UUID', () => {
    expect(validarProductoIds([ID])).toEqual([ID]);
  });

  it('rechaza una lista vacía o que no es lista', () => {
    expect(() => validarProductoIds([])).toThrow(SolicitudInvalidaError);
    expect(() => validarProductoIds('no-es-lista')).toThrow(SolicitudInvalidaError);
  });

  it(`rechaza más de ${MAXIMO_PRODUCTOS_POR_CONSULTA} productos`, () => {
    const ids = Array.from({ length: MAXIMO_PRODUCTOS_POR_CONSULTA + 1 }, () => ID);
    expect(() => validarProductoIds(ids)).toThrow(SolicitudInvalidaError);
  });

  it('rechaza identificadores que no son UUID', () => {
    expect(() => validarProductoIds(['abc'])).toThrow(SolicitudInvalidaError);
  });
});

describe('aItemPrecioStock', () => {
  it('arma el item con el formato del contrato', () => {
    const item = aItemPrecioStock({
      id: ID,
      precio: 10,
      stock: -2,
      activo: true,
      version: 4,
      actualizadoEn: new Date('2026-10-01T12:00:00Z'),
    });
    expect(item).toEqual({
      productoId: ID,
      precio: '10.00',
      moneda: 'PEN',
      stockDisponible: 0,
      estado: 'agotado',
      version: 4,
      actualizadoEn: '2026-10-01T12:00:00.000Z',
    });
  });
});
