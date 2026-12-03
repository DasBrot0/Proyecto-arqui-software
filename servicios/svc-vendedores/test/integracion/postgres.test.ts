import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { AlmacenVendedoresPg } from '../../src/adaptadores/salida/postgres/almacen-pg';
import { aplicarMigraciones } from '../../src/adaptadores/salida/postgres/migraciones';
import { crearPool } from '../../src/adaptadores/salida/postgres/pool';
import { ProveedorIdentidadSimulado } from '../../src/adaptadores/salida/terceros/proveedor-identidad-simulado';
import { ServicioDisputas } from '../../src/dominio/disputas';
import { crearEvento } from '../../src/dominio/eventos';
import { ServicioResenas } from '../../src/dominio/resenas';
import { ServicioVendedores } from '../../src/dominio/vendedores';
import { postgresDisponible, URL_PRUEBAS } from './entorno';

// Requiere `docker compose up -d` (base vendedores); se salta si PostgreSQL no responde.
describe.skipIf(!(await postgresDisponible()))('svc-vendedores sobre PostgreSQL', () => {
  const pool = crearPool(URL_PRUEBAS);
  const uow = new AlmacenVendedoresPg(pool, new ValidadorEventos());

  beforeAll(async () => {
    await aplicarMigraciones(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  it('registra, verifica, reseña y abre/resuelve una disputa con outbox e idempotencia', async () => {
    const vendedores = new ServicioVendedores(
      uow,
      new ProveedorIdentidadSimulado(),
      new CifradorAesGcm(randomUUID()),
    );
    const resenas = new ServicioResenas(uow);
    const disputas = new ServicioDisputas(uow, 7);
    const vendedorId = randomUUID();
    const comprador = randomUUID();
    const numero = String(Math.floor(10_000_000 + Math.random() * 89_999_990)).replace(/9$/, '1');
    await vendedores.registrar(vendedorId, {
      nombre: 'T',
      tipoDocumento: 'DNI',
      numeroDocumento: numero,
    });
    await vendedores.verificarPendientes(100);
    expect(await vendedores.puedePublicar(vendedorId)).toBe(true);

    const subpedidoId = randomUUID();
    const evento = crearEvento(
      'EntregaConfirmada',
      'svc-logistica',
      {
        subpedidoId,
        pedidoId: randomUUID(),
        vendedorId,
        compradorId: comprador,
        entregadoEn: new Date().toISOString(),
        evidencia: { tipo: 'foto', ref: 'x' },
      },
      'PED',
    );
    expect(await resenas.registrarEntrega(evento)).toBe(true);
    expect(await resenas.registrarEntrega(evento)).toBe(false);
    const r = await resenas.registrar(comprador, { subpedidoId, calificacion: 4 });
    expect(r.reputacion.cantidad).toBe(1);

    const d = await disputas.abrir(comprador, { subpedidoId, motivo: 'roto' });
    await disputas.resolver({ id: randomUUID(), rol: 'analista' }, d.id, {
      resolucion: 'parcial',
      montoReembolso: '10.00',
    });
    const { rows } = await pool.query(
      "SELECT tipo FROM outbox WHERE contenido->'datos'->>'disputaId' = $1 ORDER BY id",
      [d.id],
    );
    expect(rows.map((f) => f.tipo)).toEqual(['DisputaAbierta', 'DisputaResuelta']);
  });
});
