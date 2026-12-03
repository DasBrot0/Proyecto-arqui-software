import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  AlmacenArchivosMemoria,
  AlmacenCatalogoMemoria,
  CacheMemoria,
  CATEGORIA_DEMO,
  VENDEDOR_DEMO,
} from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { SanitizadorHtml } from '../../src/adaptadores/salida/terceros/sanitizador-html';
import { crearApp } from '../../src/app';
import { sanitizar } from '../../src/dominio/casos-uso/carga-masiva';
import { CARGAS_XSS, etiquetasNoPermitidas } from '../xss/cargas-xss';

// ESC-CAT-06 / ADR-TAC-CAT-06: «0 scripts ejecutables en fichas, verificado con pruebas
// automatizadas en cada release». Esta suite corre en `npm test` (y en el CI, ci.yml).
const sanitizador = new SanitizadorHtml();

describe('ESC-CAT-06: suite de cargas XSS', () => {
  it('tiene al menos 100 cargas distintas', () => {
    expect(new Set(CARGAS_XSS).size).toBeGreaterThanOrEqual(100);
  });

  it.each(CARGAS_XSS)('el sanitizador neutraliza %s', (carga) => {
    const limpio = sanitizador.limpiar(`<p>Chompa tejida</p>${carga}`);
    expect(etiquetasNoPermitidas(limpio)).toEqual([]);
    expect(limpio).toContain('<p>Chompa tejida</p>');
  });

  it('conserva el formato permitido sin cambios', () => {
    const legitimo =
      '<p>Hecha <strong>a mano</strong> en <em>Puno</em></p><ul><li>Talla M</li></ul>';
    expect(sanitizador.limpiar(legitimo)).toBe(legitimo);
    expect(sanitizador.limpiar('<ol><li>uno</li></ol>línea<br />otra')).toBe(
      '<ol><li>uno</li></ol>línea<br />otra',
    );
  });

  it('ninguna carga sobrevive de la publicación a la ficha (POST /v1/productos → GET)', async () => {
    const app = crearApp({
      uow: new AlmacenCatalogoMemoria(),
      cache: new CacheMemoria(),
      archivos: new AlmacenArchivosMemoria(),
    });
    for (const carga of CARGAS_XSS) {
      const publicado = await request(app)
        .post('/v1/productos')
        .set('X-Usuario-Id', VENDEDOR_DEMO)
        .send({
          titulo: 'Producto de prueba',
          descripcion: carga,
          precio: '10.00',
          stock: 1,
          categoriaId: CATEGORIA_DEMO,
        });
      expect(publicado.status).toBe(201);
      const ficha = await request(app).get(`/v1/productos/${publicado.body.productoId}`);
      expect(ficha.status).toBe(200);
      expect(etiquetasNoPermitidas(ficha.body.descripcion)).toEqual([]);
    }
  });

  it('la carga masiva aplica el mismo filtro a cada fila', async () => {
    async function* filas() {
      for (const [i, carga] of CARGAS_XSS.entries()) {
        yield {
          fila: i + 2,
          datos: { titulo: `Producto ${i}`, descripcion: carga, precio: 10, stock: 1 },
        };
      }
    }
    let total = 0;
    for await (const producto of sanitizar(
      sanitizador,
      [],
      VENDEDOR_DEMO,
      () => new Date(),
    )(filas())) {
      expect(etiquetasNoPermitidas(producto.descripcion)).toEqual([]);
      total++;
    }
    expect(total).toBe(CARGAS_XSS.length);
  });
});
