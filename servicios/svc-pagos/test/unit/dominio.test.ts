import { describe, expect, it } from 'vitest';
import { agregarItems, validarSolicitudCobro } from '../../src/dominio/casos-uso/cobros';
import { aCentimos, aMonto, calcularComision } from '../../src/dominio/dinero';
import { SolicitudInvalidaError } from '../../src/dominio/errores';
import { firmaValida, firmarCuerpo } from '../../src/dominio/firma-webhook';
import { AsientoDescuadradoError, crearAsiento } from '../../src/dominio/libro-mayor';
import { cuerpoCobro, PEDIDO, PROD_1, PROD_2 } from '../utilidades';

describe('dinero', () => {
  it('convierte entre cadena decimal y céntimos', () => {
    expect(aCentimos('123.4')).toBe(12340);
    expect(aCentimos('0.05')).toBe(5);
    expect(aCentimos('10')).toBe(1000);
    expect(aMonto(12340)).toBe('123.40');
    expect(aMonto(-505)).toBe('-5.05');
  });

  it('rechaza montos mal formados', () => {
    expect(() => aCentimos('1.234')).toThrow(SolicitudInvalidaError);
    expect(() => aCentimos(12)).toThrow(SolicitudInvalidaError);
    expect(() => aCentimos('9'.repeat(20))).toThrow(SolicitudInvalidaError);
  });

  it('redondea la comisión al céntimo', () => {
    expect(calcularComision(9999, 0.1)).toBe(1000);
  });
});

describe('libro mayor', () => {
  it('acepta un asiento que suma cero y descarta movimientos en cero', () => {
    const a = crearAsiento('LIBERACION', 'r1', [
      { cuenta: 'custodia', montoCentimos: -100 },
      { cuenta: 'vendedor:x', montoCentimos: 100 },
      { cuenta: 'comisiones', montoCentimos: 0 },
    ]);
    expect(a.movimientos).toHaveLength(2);
  });

  it('rechaza asientos descuadrados o con un solo movimiento', () => {
    expect(() =>
      crearAsiento('REEMBOLSO', 'x', [
        { cuenta: 'custodia', montoCentimos: -100 },
        { cuenta: 'reembolsos', montoCentimos: 90 },
      ]),
    ).toThrow(AsientoDescuadradoError);
    expect(() => crearAsiento('REEMBOLSO', 'x', [{ cuenta: 'a', montoCentimos: 0 }])).toThrow(
      AsientoDescuadradoError,
    );
  });
});

describe('firma del webhook', () => {
  it('valida la firma HMAC-SHA256 con o sin prefijo', () => {
    const firma = firmarCuerpo('{"a":1}', 'clave');
    expect(firmaValida(Buffer.from('{"a":1}'), firma, 'clave')).toBe(true);
    expect(firmaValida('{"a":1}', `sha256=${firma}`, 'clave')).toBe(true);
  });

  it('rechaza firmas alteradas, ausentes o sin secreto configurado', () => {
    const firma = firmarCuerpo('{"a":1}', 'clave');
    expect(firmaValida('{"a":2}', firma, 'clave')).toBe(false);
    expect(firmaValida('{"a":1}', undefined, 'clave')).toBe(false);
    expect(firmaValida('{"a":1}', firma, '')).toBe(false);
    expect(firmaValida('{"a":1}', 'abc', 'clave')).toBe(false);
  });
});

describe('validarSolicitudCobro', () => {
  it('acepta el contrato de POST /v1/cobros', () => {
    const s = validarSolicitudCobro(PEDIDO, cuerpoCobro());
    expect(s.montoCentimos).toBe(15000);
    expect(s.subpedidos.map((x) => x.montoCentimos)).toEqual([10000, 5000]);
  });

  it('acepta un cobro sin detalle de subpedidos', () => {
    const { subpedidos: _s, ...sinDetalle } = cuerpoCobro();
    expect(validarSolicitudCobro(PEDIDO, sinDetalle).subpedidos).toEqual([]);
  });

  it.each([
    ['sin clave', undefined, cuerpoCobro()],
    ['moneda distinta', PEDIDO, { ...cuerpoCobro(), moneda: 'USD' }],
    ['monto cero', PEDIDO, { ...cuerpoCobro(), monto: '0', subpedidos: [] }],
    ['pedidoId inválido', PEDIDO, { ...cuerpoCobro(), pedidoId: 'abc' }],
    ['suma distinta', PEDIDO, { ...cuerpoCobro(), monto: '149.00' }],
    ['subpedidos no lista', PEDIDO, { ...cuerpoCobro(), subpedidos: 'x' }],
  ])('rechaza: %s', (_caso, clave, cuerpo) => {
    expect(() => validarSolicitudCobro(clave, cuerpo)).toThrow(SolicitudInvalidaError);
  });

  it('rechaza ítems vacíos o con cantidad inválida', () => {
    const c = cuerpoCobro();
    c.subpedidos[0].items = [];
    expect(() => validarSolicitudCobro(PEDIDO, c)).toThrow(SolicitudInvalidaError);
    const d = cuerpoCobro();
    d.subpedidos[0].items[0].cantidad = 0;
    expect(() => validarSolicitudCobro(PEDIDO, d)).toThrow(SolicitudInvalidaError);
  });
});

describe('agregarItems', () => {
  it('suma las cantidades de un mismo producto entre subpedidos', () => {
    const s = validarSolicitudCobro(PEDIDO, cuerpoCobro());
    expect(agregarItems(s.subpedidos)).toEqual([
      { productoId: PROD_1, cantidad: 3 },
      { productoId: PROD_2, cantidad: 1 },
    ]);
  });
});
