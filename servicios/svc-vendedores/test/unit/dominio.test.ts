import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CifradorAesGcm } from '../../src/adaptadores/salida/cifrado/cifrador-aes';
import { AlmacenVendedoresMemoria } from '../../src/adaptadores/salida/memoria/almacen-memoria';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { ProveedorIdentidadSimulado } from '../../src/adaptadores/salida/terceros/proveedor-identidad-simulado';
import { ServicioDisputas } from '../../src/dominio/disputas';
import {
  ConflictoError,
  NoEncontradoError,
  ReglaNegocioError,
  SolicitudInvalidaError,
} from '../../src/dominio/errores';
import { crearEvento } from '../../src/dominio/eventos';
import { ServicioResenas } from '../../src/dominio/resenas';
import {
  esperaReintento,
  ESPERA_MAXIMA_MS,
  ServicioVendedores,
  validarDocumento,
} from '../../src/dominio/vendedores';

const validador = new ValidadorEventos();
const DIA = 24 * 60 * 60 * 1000;

function entorno(ahora = new Date('2026-11-20T10:00:00Z'), fallas = 0) {
  const almacen = new AlmacenVendedoresMemoria(validador);
  const reloj = { ahora };
  const cifrador = new CifradorAesGcm(randomUUID());
  const vendedores = new ServicioVendedores(
    almacen,
    new ProveedorIdentidadSimulado(fallas, () => 0),
    cifrador,
    () => reloj.ahora,
  );
  const resenas = new ServicioResenas(almacen, () => reloj.ahora);
  const disputas = new ServicioDisputas(almacen, 7, () => reloj.ahora);
  return { almacen, reloj, vendedores, resenas, disputas, cifrador };
}

function entregaConfirmada(datos: Record<string, unknown>) {
  return crearEvento('EntregaConfirmada', 'svc-logistica', datos, 'PED-1');
}

async function entregar(
  e: ReturnType<typeof entorno>,
  compradorId: string | undefined = randomUUID(),
  entregadoEn = e.reloj.ahora,
) {
  const datos = {
    subpedidoId: randomUUID(),
    pedidoId: randomUUID(),
    vendedorId: randomUUID(),
    entregadoEn: entregadoEn.toISOString(),
    evidencia: { tipo: 'foto', ref: 's3://evidencias/1.jpg' },
    ...(compradorId ? { compradorId } : {}),
  };
  const evento = entregaConfirmada(datos);
  validador.validar(evento);
  await e.resenas.registrarEntrega(evento);
  return { ...datos, evento };
}

describe('Registro y verificación de vendedores', () => {
  it('valida el formato del DNI y del RUC', () => {
    expect(validarDocumento('DNI', '12345678')).toEqual(['DNI', '12345678']);
    expect(validarDocumento('RUC', '20123456781')).toEqual(['RUC', '20123456781']);
    expect(() => validarDocumento('DNI', '123')).toThrow(SolicitudInvalidaError);
    expect(() => validarDocumento('PASAPORTE', '123')).toThrow(SolicitudInvalidaError);
  });

  it('registra PENDIENTE, guarda el documento cifrado y rechaza duplicados por índice ciego', async () => {
    const e = entorno();
    const id = randomUUID();
    const vista = await e.vendedores.registrar(id, {
      nombre: 'Tienda Ana',
      tipoDocumento: 'DNI',
      numeroDocumento: '12345678',
    });
    expect(vista.estado).toBe('PENDIENTE');
    const guardado = e.almacen.estado.vendedores.get(id)!;
    expect(guardado.documentoCifrado).not.toContain('12345678');
    expect(e.cifrador.descifrar(guardado.documentoCifrado)).toBe('12345678');
    await expect(
      e.vendedores.registrar(randomUUID(), {
        nombre: 'Otra',
        tipoDocumento: 'DNI',
        numeroDocumento: '12345678',
      }),
    ).rejects.toThrow(ConflictoError);
    await expect(
      e.vendedores.registrar(id, {
        nombre: 'x',
        tipoDocumento: 'DNI',
        numeroDocumento: '87654321',
      }),
    ).rejects.toThrow(ConflictoError);
  });

  it('verifica en segundo plano: coincide -> VERIFICADO, no coincide -> OBSERVADO', async () => {
    const e = entorno();
    const ok = randomUUID();
    const obs = randomUUID();
    await e.vendedores.registrar(ok, {
      nombre: 'A',
      tipoDocumento: 'DNI',
      numeroDocumento: '12345678',
    });
    await e.vendedores.registrar(obs, {
      nombre: 'B',
      tipoDocumento: 'DNI',
      numeroDocumento: '12345679',
    });
    expect(await e.vendedores.puedePublicar(ok)).toBe(false);
    expect(await e.vendedores.verificarPendientes()).toEqual({
      verificados: 1,
      observados: 1,
      reintentos: 0,
    });
    expect(await e.vendedores.puedePublicar(ok)).toBe(true);
    expect((await e.vendedores.estadoPropio(obs)).estado).toBe('OBSERVADO');
    expect(await e.vendedores.listarObservados()).toHaveLength(1);

    // RF-VEN-03: el analista revisa el observado
    await expect(e.vendedores.revisar(ok, true, null)).rejects.toThrow(ReglaNegocioError);
    expect((await e.vendedores.revisar(obs, false, 'Documento adulterado')).estado).toBe(
      'RECHAZADO',
    );
  });

  it('si el proveedor no responde, reintenta con espera creciente hasta 15 min', async () => {
    const e = entorno(new Date('2026-11-20T10:00:00Z'), 100);
    const id = randomUUID();
    await e.vendedores.registrar(id, {
      nombre: 'A',
      tipoDocumento: 'RUC',
      numeroDocumento: '20123456781',
    });
    expect((await e.vendedores.verificarPendientes()).reintentos).toBe(1);
    const v = e.almacen.estado.vendedores.get(id)!;
    expect(v.intentosVerificacion).toBe(1);
    expect(v.proximoIntentoEn!.getTime() - e.reloj.ahora.getTime()).toBe(30_000);
    // Antes de que venza la espera no se vuelve a intentar
    expect((await e.vendedores.verificarPendientes()).reintentos).toBe(0);
    expect(esperaReintento(2)).toBe(60_000);
    expect(esperaReintento(20)).toBe(ESPERA_MAXIMA_MS);
  });

  it('suspende al vendedor y escribe VendedorSuspendido en el outbox', async () => {
    const e = entorno();
    const id = randomUUID();
    await e.vendedores.registrar(id, {
      nombre: 'A',
      tipoDocumento: 'DNI',
      numeroDocumento: '11111111',
    });
    await e.vendedores.suspender(id, 'Fraude comprobado');
    expect(e.almacen.eventos.map((ev) => ev.tipo)).toEqual(['VendedorSuspendido']);
    await expect(e.vendedores.suspender(id, 'otra vez')).rejects.toThrow(ConflictoError);
    await expect(e.vendedores.suspender(randomUUID(), 'x')).rejects.toThrow(NoEncontradoError);
    await expect(e.vendedores.perfil(randomUUID())).rejects.toThrow(NoEncontradoError);
  });
});

describe('Reseñas solo de compras reales', () => {
  it('EntregaConfirmada habilita la reseña una sola vez aunque llegue duplicado', async () => {
    const e = entorno();
    const entrega = await entregar(e);
    expect(await e.resenas.registrarEntrega(entrega.evento)).toBe(false);
    expect(e.almacen.estado.entregas.size).toBe(1);
  });

  it('acepta una reseña por subpedido entregado y actualiza la reputación', async () => {
    const e = entorno();
    const comprador = randomUUID();
    const entrega = await entregar(e, comprador);
    const r = await e.resenas.registrar(comprador, {
      subpedidoId: entrega.subpedidoId,
      calificacion: 4,
      comentario: 'Bien',
    });
    expect(r.reputacion).toEqual({ promedio: 4, cantidad: 1 });
    await expect(
      e.resenas.registrar(comprador, { subpedidoId: entrega.subpedidoId, calificacion: 5 }),
    ).rejects.toThrow(ConflictoError);
    expect(await e.resenas.listar(entrega.vendedorId)).toHaveLength(1);
  });

  it('rechaza reseñas sin entrega, de otro comprador o con calificación inválida', async () => {
    const e = entorno();
    const entrega = await entregar(e, randomUUID());
    await expect(
      e.resenas.registrar(randomUUID(), { subpedidoId: randomUUID(), calificacion: 5 }),
    ).rejects.toThrow(ReglaNegocioError);
    await expect(
      e.resenas.registrar(randomUUID(), { subpedidoId: entrega.subpedidoId, calificacion: 5 }),
    ).rejects.toThrow(NoEncontradoError);
    await expect(
      e.resenas.registrar(randomUUID(), { subpedidoId: entrega.subpedidoId, calificacion: 6 }),
    ).rejects.toThrow(SolicitudInvalidaError);
  });
});

describe('Disputas coreografiadas', () => {
  it('abre la disputa dentro del periodo y publica DisputaAbierta (contrato válido)', async () => {
    const e = entorno();
    const comprador = randomUUID();
    const entrega = await entregar(e, comprador, new Date(e.reloj.ahora.getTime() - 2 * DIA));
    const disputa = await e.disputas.abrir(comprador, {
      subpedidoId: entrega.subpedidoId,
      motivo: 'Producto dañado',
      evidencias: ['s3://evidencias/foto.jpg'],
    });
    const [evento] = e.almacen.eventos;
    expect(evento.tipo).toBe('DisputaAbierta');
    expect(evento.datos).toMatchObject({
      disputaId: disputa.id,
      subpedidoId: entrega.subpedidoId,
      pedidoId: entrega.pedidoId,
      compradorId: comprador,
    });
    await expect(
      e.disputas.abrir(comprador, { subpedidoId: entrega.subpedidoId, motivo: 'otra' }),
    ).rejects.toThrow(ConflictoError);
  });

  it('no permite abrir fuera del periodo de reclamo ni sobre subpedidos ajenos', async () => {
    const e = entorno();
    const comprador = randomUUID();
    const vieja = await entregar(e, comprador, new Date(e.reloj.ahora.getTime() - 8 * DIA));
    await expect(
      e.disputas.abrir(comprador, { subpedidoId: vieja.subpedidoId, motivo: 'tarde' }),
    ).rejects.toThrow(ReglaNegocioError);
    const ajena = await entregar(e, randomUUID());
    await expect(
      e.disputas.abrir(comprador, { subpedidoId: ajena.subpedidoId, motivo: 'x' }),
    ).rejects.toThrow(NoEncontradoError);
    await expect(
      e.disputas.abrir(comprador, {
        subpedidoId: ajena.subpedidoId,
        motivo: 'x',
        evidencias: 'no',
      }),
    ).rejects.toThrow(SolicitudInvalidaError);
    expect(e.almacen.eventos).toHaveLength(0);
  });

  it('el analista resuelve y se publica DisputaResuelta; un parcial exige monto', async () => {
    const e = entorno();
    const comprador = randomUUID();
    const analista = { id: randomUUID(), rol: 'analista' as const };
    const entrega = await entregar(e, comprador);
    const disputa = await e.disputas.abrir(comprador, {
      subpedidoId: entrega.subpedidoId,
      motivo: 'Incompleto',
    });
    await e.disputas.agregarMensaje({ id: comprador, rol: 'usuario' }, disputa.id, {
      texto: 'Faltan piezas',
      evidenciaRef: 's3://evidencias/2.jpg',
    });
    await expect(
      e.disputas.agregarMensaje({ id: randomUUID(), rol: 'usuario' }, disputa.id, { texto: 'x' }),
    ).rejects.toThrow(NoEncontradoError);
    await expect(
      e.disputas.resolver(analista, disputa.id, { resolucion: 'parcial' }),
    ).rejects.toThrow(SolicitudInvalidaError);
    await expect(e.disputas.resolver(analista, disputa.id, { resolucion: 'x' })).rejects.toThrow(
      SolicitudInvalidaError,
    );
    const resuelta = await e.disputas.resolver(analista, disputa.id, {
      resolucion: 'parcial',
      montoReembolso: '25.50',
    });
    expect(resuelta.estado).toBe('RESUELTA');
    expect(e.almacen.eventos.map((ev) => ev.tipo)).toEqual(['DisputaAbierta', 'DisputaResuelta']);
    expect(e.almacen.eventos[1].datos).toMatchObject({
      resolucion: 'parcial',
      montoReembolso: '25.50',
      compradorId: comprador, // opcional: svc-tiempo-real avisa también al comprador
    });
    await expect(
      e.disputas.resolver(analista, disputa.id, { resolucion: 'a_favor_vendedor' }),
    ).rejects.toThrow(ConflictoError);
    await expect(
      e.disputas.agregarMensaje(analista, disputa.id, { texto: 'tarde' }),
    ).rejects.toThrow(ConflictoError);
    const detalle = await e.disputas.obtener(analista, disputa.id);
    expect(detalle.mensajes).toHaveLength(1);
    expect(await e.disputas.listarAbiertas()).toHaveLength(0);
  });

  it('si falla el caso de uso no queda nada a medias (rollback)', async () => {
    const e = entorno();
    const comprador = randomUUID();
    const entrega = await entregar(e, comprador);
    await expect(
      e.almacen.ejecutar(async (tx) => {
        await tx.disputas.guardar({
          id: randomUUID(),
          subpedidoId: entrega.subpedidoId,
          pedidoId: entrega.pedidoId,
          vendedorId: entrega.vendedorId,
          compradorId: comprador,
          motivo: 'x',
          evidencias: [],
          estado: 'ABIERTA',
          resolucion: null,
          montoReembolso: null,
          abiertaEn: new Date(),
          resueltaEn: null,
          resueltaPor: null,
        });
        throw new Error('falla');
      }),
    ).rejects.toThrow('falla');
    expect(e.almacen.estado.disputas.size).toBe(0);
  });
});

describe('Adaptadores', () => {
  it('el cifrador exige una clave suficiente y el índice ciego es determinista', () => {
    expect(() => new CifradorAesGcm('corta')).toThrow();
    const c = new CifradorAesGcm(randomUUID());
    expect(c.indiceCiego('DNI:1')).toBe(c.indiceCiego('DNI:1'));
    expect(c.cifrar('1')).not.toBe(c.cifrar('1'));
  });
});
