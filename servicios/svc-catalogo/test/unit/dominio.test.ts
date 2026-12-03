import { describe, expect, it, vi } from 'vitest';
import {
  AlmacenCatalogoMemoria,
  CacheMemoria,
  PRODUCTOS_DEMO,
  VENDEDOR_DEMO,
} from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { SanitizadorHtml } from '../../src/adaptadores/salida/terceros/sanitizador-html';
import { construirArbol, esVisible, moderar } from '../../src/dominio/catalogo';
import { ConsultasCatalogo, claveFicha } from '../../src/dominio/casos-uso/consultas';
import { ReaccionesCatalogo } from '../../src/dominio/casos-uso/eventos-entrantes';
import { ComandosProductos } from '../../src/dominio/casos-uso/productos';
import { NoEncontradoError, SolicitudInvalidaError } from '../../src/dominio/errores';
import { crearEvento } from '../../src/dominio/eventos';
import type { Cache } from '../../src/dominio/puertos';

const CON_STOCK = '11111111-1111-4111-8111-111111111111';
const AGOTADO = '22222222-2222-4222-8222-222222222222';
const PEDIDO = '77777777-7777-4777-8777-777777777777';
const validador = new ValidadorEventos();

function entorno() {
  const uow = new AlmacenCatalogoMemoria(undefined, undefined, validador);
  const cache = new CacheMemoria();
  return {
    uow,
    cache,
    consultas: new ConsultasCatalogo(uow, cache),
    comandos: new ComandosProductos(uow, cache, new SanitizadorHtml()),
    reacciones: new ReaccionesCatalogo(uow, cache),
  };
}

const pagoConfirmado = (items: { productoId: string; cantidad: number }[]) =>
  crearEvento(
    'PagoConfirmado',
    'svc-pagos',
    {
      pagoId: PEDIDO,
      pedidoId: PEDIDO,
      monto: '59.90',
      moneda: 'PEN',
      confirmadoEn: new Date().toISOString(),
      items,
    },
    PEDIDO,
  );

describe('reglas del catálogo', () => {
  it('un producto solo es visible si está activo, moderado y sin suspensión', () => {
    const base = {
      activo: true,
      ocultoPorSuspension: false,
      estadoModeracion: 'publicado' as const,
    };
    expect(esVisible(base)).toBe(true);
    expect(esVisible({ ...base, ocultoPorSuspension: true })).toBe(false);
    expect(esVisible({ ...base, estadoModeracion: 'en_revision' })).toBe(false);
  });

  it('arma el árbol de categorías ordenado', () => {
    const arbol = construirArbol([
      { id: 'b', nombre: 'Textil', padreId: null },
      { id: 'a', nombre: 'Arte', padreId: null },
      { id: 'c', nombre: 'Mantas', padreId: 'b' },
    ]);
    expect(arbol.map((n) => n.nombre)).toEqual(['Arte', 'Textil']);
    expect(arbol[1].hijas[0].nombre).toBe('Mantas');
  });

  it('modera por término (sin tildes ni mayúsculas) y por expresión', () => {
    const reglas = [
      { tipo: 'termino' as const, valor: 'réplica' },
      { tipo: 'expresion' as const, valor: 'whats?app\\s*\\d+' },
      { tipo: 'expresion' as const, valor: '([mal' },
    ];
    expect(moderar('Zapatilla REPLICA original', reglas)).toBe('en_revision');
    expect(moderar('Escríbeme al whatsapp 999', reglas)).toBe('en_revision');
    expect(moderar('Chompa de alpaca', reglas)).toBe('publicado');
  });
});

describe('Cache-Aside de la ficha', () => {
  it('lee de la caché en la segunda consulta', async () => {
    const { consultas, cache } = entorno();
    await consultas.ficha(CON_STOCK);
    await consultas.ficha(CON_STOCK);
    expect(cache.aciertos).toBe(1);
  });

  it('si la caché falla, lee de la base (degradación)', async () => {
    const { uow } = entorno();
    const rota: Cache = {
      obtener: vi.fn().mockResolvedValue(null),
      guardar: vi.fn().mockResolvedValue(undefined),
      invalidar: vi.fn().mockResolvedValue(undefined),
    };
    const ficha = await new ConsultasCatalogo(uow, rota).ficha(CON_STOCK);
    expect(ficha.precio).toBe('59.90');
  });

  it('precio y stock nunca se leen de la caché', async () => {
    const { consultas, cache } = entorno();
    await cache.guardar(claveFicha(CON_STOCK), { precio: '1.00' });
    const [item] = await consultas.preciosStock([CON_STOCK]);
    expect(item.precio).toBe('59.90');
    expect(cache.aciertos).toBe(0);
  });

  it('lanza NoEncontrado para productos que no existen', async () => {
    const { consultas } = entorno();
    await expect(consultas.ficha('99999999-9999-4999-8999-999999999999')).rejects.toThrow(
      NoEncontradoError,
    );
  });
});

describe('ComandosProductos', () => {
  it('valida los campos al publicar', async () => {
    const { comandos } = entorno();
    await expect(comandos.publicar(VENDEDOR_DEMO, { titulo: 'ab' })).rejects.toThrow(
      SolicitudInvalidaError,
    );
    await expect(
      comandos.publicar(VENDEDOR_DEMO, { titulo: 'Gorro', precio: 1.234, stock: 1 }),
    ).rejects.toThrow(SolicitudInvalidaError);
    await expect(
      comandos.publicar(VENDEDOR_DEMO, { titulo: 'Gorro', precio: 10, stock: -1 }),
    ).rejects.toThrow(SolicitudInvalidaError);
    await expect(
      comandos.publicar(VENDEDOR_DEMO, {
        titulo: 'Gorro',
        precio: 10,
        stock: 1,
        categoriaId: '99999999-9999-4999-8999-999999999999',
      }),
    ).rejects.toThrow('La categoría no existe');
    await expect(
      comandos.publicar(VENDEDOR_DEMO, { titulo: 'x'.repeat(151), precio: 10, stock: 1 }),
    ).rejects.toThrow(SolicitudInvalidaError);
    await expect(
      comandos.publicar(VENDEDOR_DEMO, {
        titulo: 'Gorro',
        precio: 10,
        stock: 1,
        descripcion: 5,
      }),
    ).rejects.toThrow(SolicitudInvalidaError);
    await expect(
      comandos.publicar(VENDEDOR_DEMO, { titulo: 'Gorro', precio: 10, stock: 1, atributos: 'x' }),
    ).rejects.toThrow(SolicitudInvalidaError);
    await expect(
      comandos.publicar(VENDEDOR_DEMO, { titulo: 'Gorro', precio: 10, stock: 1, activo: 'si' }),
    ).rejects.toThrow(SolicitudInvalidaError);
  });

  it('deja en revisión lo que coincide con una regla y vuelve a moderar al editar', async () => {
    const { comandos, uow } = entorno();
    uow.agregarRegla({ tipo: 'termino', valor: 'replica' });
    const p = await comandos.publicar(VENDEDOR_DEMO, {
      titulo: 'Zapatilla replica',
      precio: 10,
      stock: 1,
      atributos: { talla: 40 },
    });
    expect(p.estadoModeracion).toBe('en_revision');
    const editado = await comandos.actualizar(VENDEDOR_DEMO, p.id, {
      titulo: 'Zapatilla original',
      descripcion: '<em>nueva</em>',
    });
    expect(editado.estadoModeracion).toBe('publicado');
    expect(editado.version).toBe(2);
    expect(uow.outbox.map((e) => e.tipo)).toEqual(['ProductoActualizado', 'ProductoActualizado']);
  });

  it('valida las categorías', async () => {
    const { comandos } = entorno();
    await expect(comandos.guardarCategoria({ nombre: 'x' })).rejects.toThrow();
    await expect(
      comandos.guardarCategoria({
        nombre: 'Hija',
        padreId: '99999999-9999-4999-8999-999999999999',
      }),
    ).rejects.toThrow('La categoría padre no existe');
    const id = '88888888-8888-4888-8888-888888888888';
    await expect(comandos.guardarCategoria({ id, nombre: 'Propia', padreId: id })).rejects.toThrow(
      SolicitudInvalidaError,
    );
  });
});

describe('Reacciones a eventos (consumidores idempotentes)', () => {
  it('PagoConfirmado descuenta el stock una sola vez aunque llegue duplicado', async () => {
    const { reacciones, uow, cache } = entorno();
    await cache.guardar(claveFicha(CON_STOCK), { viejo: true });
    const evento = pagoConfirmado([{ productoId: CON_STOCK, cantidad: 2 }]);
    expect(await reacciones.pagoConfirmado(evento)).toEqual([CON_STOCK]);
    expect(await reacciones.pagoConfirmado(evento)).toEqual([]);
    expect(uow.producto(CON_STOCK)).toMatchObject({ stock: 10, unidadesVendidas: 2 });
    expect(cache.valores.has(claveFicha(CON_STOCK))).toBe(false);
    expect(uow.outbox).toHaveLength(1);
  });

  it('nunca deja el stock negativo y avisa la sobreventa', async () => {
    const { uow, cache } = entorno();
    const alSobrevender = vi.fn();
    const reacciones = new ReaccionesCatalogo(uow, cache, alSobrevender);
    await reacciones.pagoConfirmado(
      pagoConfirmado([
        { productoId: AGOTADO, cantidad: 1 },
        { productoId: '99999999-9999-4999-8999-999999999999', cantidad: 1 },
      ]),
    );
    expect(uow.producto(AGOTADO)!.stock).toBe(0);
    expect(alSobrevender).toHaveBeenCalledWith(AGOTADO, 1);
  });

  it('PedidoCancelado repone exactamente lo descontado (compensación de Catálogo)', async () => {
    const { reacciones, uow } = entorno();
    await reacciones.pagoConfirmado(pagoConfirmado([{ productoId: CON_STOCK, cantidad: 3 }]));
    const cancelado = crearEvento(
      'PedidoCancelado',
      'svc-pedidos',
      { pedidoId: PEDIDO, motivo: 'comprador', canceladoEn: new Date().toISOString() },
      PEDIDO,
    );
    expect(await reacciones.pedidoCancelado(cancelado)).toEqual([CON_STOCK]);
    expect(await reacciones.pedidoCancelado(cancelado)).toEqual([]);
    // Un segundo evento de cancelación distinto tampoco repone dos veces
    expect(
      await reacciones.pedidoCancelado({ ...cancelado, eventId: crypto.randomUUID() }),
    ).toEqual([]);
    expect(uow.producto(CON_STOCK)).toMatchObject({ stock: 12, unidadesVendidas: 0 });
  });

  it('VendedorSuspendido oculta todos sus productos y publica un evento por producto', async () => {
    const { reacciones, uow, consultas } = entorno();
    const evento = crearEvento(
      'VendedorSuspendido',
      'svc-vendedores',
      { vendedorId: VENDEDOR_DEMO, motivo: 'fraude', suspendidoEn: new Date().toISOString() },
      'VEN-1',
    );
    const ocultos = await reacciones.vendedorSuspendido(evento);
    expect(ocultos).toHaveLength(PRODUCTOS_DEMO.length);
    expect(
      uow.outbox.every((e) => (e.datos as { estado: string }).estado === 'no_disponible'),
    ).toBe(true);
    await expect(consultas.ficha(CON_STOCK)).rejects.toThrow(NoEncontradoError);
    expect(await reacciones.vendedorSuspendido(evento)).toEqual([]);
  });

  it('ESC-CAT-08: tras VendedorSuspendido nada del vendedor queda visible, ni desde la caché', async () => {
    const { reacciones, consultas, cache } = entorno();
    // La ficha ya estaba en caché (Cache-Aside) antes de la suspensión
    await consultas.ficha(CON_STOCK);
    expect(cache.valores.has(claveFicha(CON_STOCK))).toBe(true);
    await reacciones.vendedorSuspendido(
      crearEvento(
        'VendedorSuspendido',
        'svc-vendedores',
        { vendedorId: VENDEDOR_DEMO, motivo: 'fraude', suspendidoEn: new Date().toISOString() },
        'VEN-2',
      ),
    );
    expect(cache.valores.has(claveFicha(CON_STOCK))).toBe(false);
    await expect(consultas.ficha(CON_STOCK)).rejects.toThrow(NoEncontradoError);
    // La API de precio y stock (checkout) ya no lo vende y la navegación por categorías no lo lista
    const items = await consultas.preciosStock(PRODUCTOS_DEMO.map((p) => p.id));
    expect(items.every((i) => i.estado === 'no_disponible')).toBe(true);
    expect(await consultas.productosDeCategoria(PRODUCTOS_DEMO[0].categoriaId!, 1)).toEqual([]);
  });

  it('si algo falla dentro de la transacción no queda nada a medias', async () => {
    const { uow, cache } = entorno();
    const reacciones = new ReaccionesCatalogo(uow, cache, () => {
      throw new Error('falla');
    });
    await expect(
      reacciones.pagoConfirmado(pagoConfirmado([{ productoId: AGOTADO, cantidad: 1 }])),
    ).rejects.toThrow('falla');
    expect(uow.outbox).toHaveLength(0);
  });
});
