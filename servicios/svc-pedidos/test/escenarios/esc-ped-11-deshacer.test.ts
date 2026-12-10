import { describe, expect, it, vi } from 'vitest';
import { crearEntorno, COMPRADOR, PROD_1, OTRO } from '../dobles';

describe('ESC-PED-11: recuperar cantidad durante diez segundos', () => {
  it('restaura una sola vez y conserva la identidad del comprador', async () => {
    const { carrito } = crearEntorno();
    await carrito.poner(COMPRADOR, PROD_1, 7);
    await carrito.quitar(COMPRADOR, PROD_1);
    await expect(carrito.deshacer(OTRO, PROD_1)).rejects.toThrow();
    expect((await carrito.ver(COMPRADOR)).items).toHaveLength(0);
    await carrito.deshacer(COMPRADOR, PROD_1);
    expect((await carrito.ver(COMPRADOR)).items[0].cantidad).toBe(7);
    await expect(carrito.deshacer(COMPRADOR, PROD_1)).rejects.toThrow();
  });
  it('rechaza una copia vencida o invalidada por una actualización', async () => {
    vi.useFakeTimers();
    try {
      const { carrito } = crearEntorno();
      await carrito.poner(COMPRADOR, PROD_1, 3);
      await carrito.quitar(COMPRADOR, PROD_1);
      vi.advanceTimersByTime(10001);
      await expect(carrito.deshacer(COMPRADOR, PROD_1)).rejects.toThrow();
      await carrito.poner(COMPRADOR, PROD_1, 8);
      await expect(carrito.deshacer(COMPRADOR, PROD_1)).rejects.toThrow();
      expect((await carrito.ver(COMPRADOR)).items[0].cantidad).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });
});
