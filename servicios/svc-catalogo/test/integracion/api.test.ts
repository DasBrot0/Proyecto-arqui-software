import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  AlmacenArchivosMemoria,
  AlmacenCatalogoMemoria,
  CacheMemoria,
  CATEGORIA_DEMO,
  VENDEDOR_DEMO,
} from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { crearApp } from '../../src/app';

const CON_STOCK = '11111111-1111-4111-8111-111111111111';
const AGOTADO = '22222222-2222-4222-8222-222222222222';
const INACTIVO = '33333333-3333-4333-8333-333333333333';
const OTRO_VENDEDOR = '66666666-6666-4666-8666-666666666666';

function entorno() {
  const uow = new AlmacenCatalogoMemoria(undefined, undefined, new ValidadorEventos());
  const cache = new CacheMemoria();
  const app = crearApp({ uow, cache, archivos: new AlmacenArchivosMemoria() });
  return { app, uow, cache };
}

describe('API de svc-catalogo', () => {
  const { app } = entorno();

  it('GET /salud y /salud/lista responden ok', async () => {
    const res = await request(app).get('/salud');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ estado: 'ok' });
    expect((await request(app).get('/salud/lista')).status).toBe(200);
    const caido = crearApp({
      verificarListo: async () => {
        throw new Error('sin base');
      },
    });
    expect((await request(caido).get('/salud/lista')).status).toBe(503);
  });

  it('POST /v1/precios-stock/consultas devuelve precio, estado y vendedor', async () => {
    const res = await request(app)
      .post('/v1/precios-stock/consultas')
      .send({ productoIds: [CON_STOCK, AGOTADO] });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0]).toMatchObject({
      precio: '59.90',
      estado: 'disponible',
      vendedorId: VENDEDOR_DEMO,
    });
    expect(res.body.items[1]).toMatchObject({ estado: 'agotado', stockDisponible: 0 });
  });

  it('responde 400 ante una solicitud inválida o JSON mal formado', async () => {
    const res = await request(app).post('/v1/precios-stock/consultas').send({ productoIds: [] });
    expect(res.status).toBe(400);
    const malJson = await request(app)
      .post('/v1/precios-stock/consultas')
      .set('content-type', 'application/json')
      .send('{mal');
    expect(malJson.status).toBe(400);
  });

  it('responde 500 y registra el error si la base falla', async () => {
    const appConFallas = crearApp({ porcentajeFallas: 100 });
    const res = await request(appConFallas)
      .post('/v1/precios-stock/consultas')
      .send({ productoIds: [CON_STOCK] });
    expect(res.status).toBe(500);
  });

  it('GET /metricas expone las métricas en formato Prometheus', async () => {
    const res = await request(app).get('/metricas');
    expect(res.status).toBe(200);
    expect(res.text).toContain('http_solicitudes_total');
    expect(res.text).toContain('ruta="/v1/precios-stock/consultas"');
  });
});

describe('Ficha de producto y categorías (Cache-Aside)', () => {
  it('la primera lectura llena la caché y la edición la invalida', async () => {
    const { app, cache, uow } = entorno();
    const primera = await request(app).get(`/v1/productos/${CON_STOCK}`);
    expect(primera.status).toBe(200);
    expect(primera.body).toMatchObject({ titulo: 'Chompa de alpaca', precio: '59.90' });
    expect(cache.valores.has(`cat:producto:${CON_STOCK}`)).toBe(true);

    await request(app).get(`/v1/productos/${CON_STOCK}`);
    expect(cache.aciertos).toBe(1);

    const edicion = await request(app)
      .patch(`/v1/productos/${CON_STOCK}`)
      .set('X-Usuario-Id', VENDEDOR_DEMO)
      .send({ precio: 65 });
    expect(edicion.status).toBe(200);
    expect(cache.valores.has(`cat:producto:${CON_STOCK}`)).toBe(false);
    expect(uow.outbox.at(-1)).toMatchObject({ tipo: 'ProductoActualizado' });

    const nueva = await request(app).get(`/v1/productos/${CON_STOCK}`);
    expect(nueva.body.precio).toBe('65.00');
  });

  it('responde 404 para productos inexistentes, no visibles o ids inválidos', async () => {
    const { app } = entorno();
    expect((await request(app).get(`/v1/productos/${INACTIVO}`)).status).toBe(404);
    expect((await request(app).get('/v1/productos/abc')).status).toBe(404);
  });

  it('no permite editar un producto ajeno (404) ni sin usuario (403)', async () => {
    const { app } = entorno();
    const ajeno = await request(app)
      .patch(`/v1/productos/${CON_STOCK}`)
      .set('X-Usuario-Id', OTRO_VENDEDOR)
      .send({ precio: 1 });
    expect(ajeno.status).toBe(404);
    const sinUsuario = await request(app).patch(`/v1/productos/${CON_STOCK}`).send({ precio: 1 });
    expect(sinUsuario.status).toBe(403);
  });

  it('publica un producto, lo lista en mis publicaciones y sanitiza la descripción', async () => {
    const { app, uow } = entorno();
    const res = await request(app).post('/v1/productos').set('X-Usuario-Id', OTRO_VENDEDOR).send({
      titulo: 'Manta andina',
      descripcion: '<p>Tejida <script>alert(1)</script><a href="x">a mano</a></p>',
      precio: '89.90',
      stock: 3,
      categoriaId: CATEGORIA_DEMO,
    });
    expect(res.status).toBe(201);
    const producto = uow.producto(res.body.productoId)!;
    expect(producto.descripcion).toBe('<p>Tejida a mano</p>');
    const mias = await request(app)
      .get('/v1/vendedor/productos')
      .set('X-Usuario-Id', OTRO_VENDEDOR);
    expect(mias.body.items).toHaveLength(1);
  });

  it('ESC-CAT-01: lista los productos visibles de una categoría sin el motor de búsqueda', async () => {
    const { app } = entorno();
    const res = await request(app).get(`/v1/categorias/${CATEGORIA_DEMO}/productos`);
    expect(res.status).toBe(200);
    const ids = res.body.items.map((p: { productoId: string }) => p.productoId);
    expect(ids.sort()).toEqual([CON_STOCK, AGOTADO]); // el inactivo no aparece
    expect((await request(app).get('/v1/categorias/abc/productos')).status).toBe(400);
    expect(
      (await request(app).get(`/v1/categorias/${CATEGORIA_DEMO}/productos?pagina=0`)).status,
    ).toBe(400);
    const vacia = await request(app).get(`/v1/categorias/${CATEGORIA_DEMO}/productos?pagina=2`);
    expect(vacia.body.items).toEqual([]);
  });

  it('el árbol de categorías se cachea y se invalida al cambiar una categoría', async () => {
    const { app, cache } = entorno();
    const arbol = await request(app).get('/v1/categorias');
    expect(arbol.body.categorias[0]).toMatchObject({ nombre: 'Artesanía', hijas: [] });
    expect(cache.valores.has('cat:categorias')).toBe(true);

    const sinPermiso = await request(app).post('/v1/categorias').send({ nombre: 'Textiles' });
    expect(sinPermiso.status).toBe(403);
    const creada = await request(app)
      .post('/v1/categorias')
      .set('X-Rol', 'admin-catalogo')
      .send({ nombre: 'Textiles', padreId: CATEGORIA_DEMO });
    expect(creada.status).toBe(201);
    expect(cache.valores.has('cat:categorias')).toBe(false);
    const renombrada = await request(app)
      .put(`/v1/categorias/${creada.body.id}`)
      .set('X-Rol', 'admin-catalogo')
      .send({ nombre: 'Tejidos', padreId: CATEGORIA_DEMO });
    expect(renombrada.status).toBe(200);
    const nuevo = await request(app).get('/v1/categorias');
    expect(nuevo.body.categorias[0].hijas[0].nombre).toBe('Tejidos');
  });
});

describe('Cargas masivas y exportación interna', () => {
  it('registra, consulta y cancela una carga', async () => {
    const { app } = entorno();
    const csv = 'titulo,descripcion,precio,stock\nGorro,lana,20,5\n';
    const res = await request(app)
      .post('/v1/cargas')
      .set('X-Usuario-Id', VENDEDOR_DEMO)
      .send({ nombre: 'productos.csv', contenido: csv });
    expect(res.status).toBe(202);
    const progreso = await request(app)
      .get(`/v1/cargas/${res.body.cargaId}`)
      .set('X-Usuario-Id', VENDEDOR_DEMO);
    expect(progreso.body.estado).toBe('PENDIENTE');
    const ajena = await request(app)
      .get(`/v1/cargas/${res.body.cargaId}`)
      .set('X-Usuario-Id', OTRO_VENDEDOR);
    expect(ajena.status).toBe(404);
    const cancelacion = await request(app)
      .post(`/v1/cargas/${res.body.cargaId}/cancelacion`)
      .set('X-Usuario-Id', VENDEDOR_DEMO);
    expect(cancelacion.status).toBe(202);
  });

  it('exporta productos por ids o por página con su visibilidad', async () => {
    const { app } = entorno();
    const porIds = await request(app).get(`/v1/interno/productos?ids=${CON_STOCK},${INACTIVO}`);
    expect(porIds.body.items.map((p: { visible: boolean }) => p.visible)).toEqual([true, false]);
    const pagina = await request(app).get('/v1/interno/productos?pagina=1&tamano=2');
    expect(pagina.body.items).toHaveLength(2);
  });
});

// ESC-CAT-01, degradación en cascada: búsqueda básica de respaldo cuando OpenSearch no responde
describe('Búsqueda básica de respaldo (API interna para svc-busqueda)', () => {
  it('busca sin distinguir mayúsculas ni tildes y solo devuelve productos visibles', async () => {
    const { app } = entorno();
    const res = await request(app).get('/v1/interno/busqueda-basica?q=CERAMICA');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 1, pagina: 1 });
    expect(res.body.items[0]).toMatchObject({ productoId: AGOTADO, visible: true });
    // «Café de Villa Rica» existe pero está inactivo
    expect((await request(app).get('/v1/interno/busqueda-basica?q=cafe')).body.total).toBe(0);
  });

  it('exige todas las palabras y no tolera errores de tipeo (eso lo hace OpenSearch)', async () => {
    const { app } = entorno();
    const ambas = await request(app).get('/v1/interno/busqueda-basica?q=chompa alpaca');
    expect(ambas.body.items.map((p: { productoId: string }) => p.productoId)).toEqual([CON_STOCK]);
    expect((await request(app).get('/v1/interno/busqueda-basica?q=chompa seda')).body.total).toBe(
      0,
    );
    expect((await request(app).get('/v1/interno/busqueda-basica?q=chompa alpca')).body.total).toBe(
      0,
    );
  });

  it('aplica filtros y orden, y valida los parámetros', async () => {
    const { app } = entorno();
    const conStock = await request(app).get('/v1/interno/busqueda-basica?soloConStock=true');
    expect(conStock.body.items.map((p: { productoId: string }) => p.productoId)).toEqual([
      CON_STOCK,
    ]);
    const caros = await request(app).get(
      '/v1/interno/busqueda-basica?precioMin=100&orden=precio_desc',
    );
    expect(caros.body.items.map((p: { productoId: string }) => p.productoId)).toEqual([AGOTADO]);
    const pagina = await request(app).get('/v1/interno/busqueda-basica?limite=1&pagina=2');
    expect(pagina.body).toMatchObject({ total: 2, pagina: 2 });
    expect(pagina.body.items).toHaveLength(1);
    for (const malo of ['orden=x', 'categoria=abc', 'limite=25', 'pagina=0', 'precioMin=-1']) {
      expect((await request(app).get(`/v1/interno/busqueda-basica?${malo}`)).status).toBe(400);
    }
  });

  it('bulkhead: con el compartimento lleno responde 503 al instante con Retry-After', async () => {
    const uow = new AlmacenCatalogoMemoria();
    let soltar = () => {};
    const bloqueada = new Promise<void>((r) => (soltar = r));
    const ejecutar = uow.ejecutar.bind(uow);
    uow.ejecutar = async (fn) => {
      await bloqueada;
      return ejecutar(fn);
    };
    const app = crearApp({ uow, maximoBusquedasBasicas: 1 });
    const primera = request(app)
      .get('/v1/interno/busqueda-basica?q=chompa')
      .then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    const segunda = await request(app).get('/v1/interno/busqueda-basica?q=chompa');
    expect(segunda.status).toBe(503);
    expect(segunda.headers['retry-after']).toBe('5');
    soltar();
    expect((await primera).status).toBe(200);
    const metricas = await request(app).get('/metricas');
    expect(metricas.text).toMatch(/catalogo_busqueda_basica_total\{resultado="saturada"/);
  });
});
