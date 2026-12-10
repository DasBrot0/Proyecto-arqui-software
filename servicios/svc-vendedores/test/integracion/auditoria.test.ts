import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import { AlmacenVendedoresMemoria } from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { ProveedorIdentidadSimulado } from '../../src/adaptadores/salida/terceros/proveedor-identidad-simulado';
import { crearApp } from '../../src/app';
import { ServicioDisputas } from '../../src/dominio/disputas';
import { ServicioResenas } from '../../src/dominio/resenas';
import { ServicioVendedores } from '../../src/dominio/vendedores';

// ESC-VEN-11 y ESC-VEN-05: la vista de auditoría del back-office muestra lo guardado, nunca el número.

const ANALISTA = randomUUID();

function crear() {
  const almacen = new AlmacenVendedoresMemoria(new ValidadorEventos());
  const vendedores = new ServicioVendedores(
    almacen,
    new ProveedorIdentidadSimulado(),
    new CifradorAesGcm(randomUUID()),
  );
  const resenas = new ServicioResenas(almacen);
  const disputas = new ServicioDisputas(almacen, 7);
  const app = crearApp({ vendedores, resenas, disputas, auditoria: almacen });
  const registrar = (tipoDocumento: string, numeroDocumento: string, id = randomUUID()) =>
    request(app)
      .post('/v1/vendedores')
      .set('X-Usuario-Id', id)
      .send({ nombre: 'Tienda', tipoDocumento, numeroDocumento });
  const auditoria = () =>
    request(app)
      .get('/v1/auditoria/vendedores')
      .set('X-Usuario-Id', ANALISTA)
      .set('X-Rol', 'analista');
  return { almacen, vendedores, app, registrar, auditoria };
}

describe('Auditoría de vendedores (back-office, ESC-VEN-11)', () => {
  it('solo el analista la ve', async () => {
    const { app } = crear();
    const res = await request(app).get('/v1/auditoria/vendedores').set('X-Usuario-Id', ANALISTA);
    expect(res.status).toBe(403);
  });

  it('muestra el documento cifrado e indexado, nunca en claro, y el duplicado no entra', async () => {
    const { registrar, auditoria } = crear();
    expect((await registrar('DNI', '12345678')).status).toBe(202);
    expect((await registrar('RUC', '20123456781')).status).toBe(202);

    const res = await auditoria();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.items).toHaveLength(2);
    for (const v of res.body.items) {
      expect(v.documentoCifrado).toMatch(/^[A-Za-z0-9+/]+=*\.[A-Za-z0-9+/]+=*\.[A-Za-z0-9+/]+=*$/);
    }
    expect(res.body.resumen).toMatchObject({ total: 2, porEstado: { PENDIENTE: 2 }, alterados: 0 });
    const texto = JSON.stringify(res.body);
    expect(texto).not.toContain('12345678');
    expect(texto).not.toContain('20123456781');

    // Mismo DNI con otro usuario: 409 por índice ciego, sin descifrar
    expect((await registrar('DNI', '12345678')).status).toBe(409);
    expect((await auditoria()).body.items).toHaveLength(2);
  });

  it('ESC-VEN-05: titular inconsistente (DNI que termina en 9) queda OBSERVADO', async () => {
    const { registrar, auditoria, vendedores } = crear();
    const id = randomUUID();
    await registrar('DNI', '45678919', id);
    await vendedores.verificarPendientes();
    const res = await auditoria();
    expect(res.body.items.find((v: { id: string }) => v.id === id).estado).toBe('OBSERVADO');
    expect(res.body.resumen).toMatchObject({ porEstado: { OBSERVADO: 1 }, alterados: 0 });
  });

  it('un documento alterado en la base aparece OBSERVADO y se cuenta en alterados', async () => {
    const { registrar, auditoria, vendedores, almacen } = crear();
    const id = randomUUID();
    await registrar('DNI', '12345678', id);
    await registrar('DNI', '87654321');
    await vendedores.verificarPendientes();

    // El atacante cambia los datos cifrados (como el UPDATE de DESPLIEGUE-LOCAL §7.12)
    const v = almacen.estado.vendedores.get(id)!;
    const [iv, etiqueta] = v.documentoCifrado.split('.');
    v.documentoCifrado = [iv, etiqueta, Buffer.from('11111111').toString('base64')].join('.');
    v.estado = 'PENDIENTE';
    v.proximoIntentoEn = new Date();
    await vendedores.verificarPendientes();

    const res = await auditoria();
    expect(res.body.resumen).toMatchObject({
      porEstado: { VERIFICADO: 1, OBSERVADO: 1 },
      alterados: 1,
    });
    expect(res.body.items.find((x: { id: string }) => x.id === id).estado).toBe('OBSERVADO');
  });
});
