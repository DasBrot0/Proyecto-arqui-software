import { describe, it, expect } from 'vitest';
import { EnviadorCampana } from '../../src/dominio/campanas';
import { Notificador } from '../../src/dominio/notificador';
import { crearEvento } from '../../src/dominio/eventos';
import {
  CanalMemoria,
  DirectorioMemoria,
  RegistroEnviosMemoria,
} from '../../src/adaptadores/salida/memoria/memoria';
import { colaDeEspera } from '../../src/adaptadores/entrada/consumidor-eventos';
import { ValidadorEventos } from '../../src/adaptadores/salida/mensajeria/validador-eventos';
import { TurnosCampana } from '../../src/adaptadores/entrada/campanas';

describe('ESC-PED-04: campaña independiente e idempotente', () => {
  it('espacia los envíos concurrentes y vuelve a comprobar la prioridad en cada turno', async () => {
    const limitador = new TurnosCampana(80);
    const inicio = performance.now();
    let comprobaciones = 0;
    await Promise.all(
      Array.from({ length: 20 }, () =>
        limitador.esperar(async () => {
          comprobaciones++;
        }),
      ),
    );
    expect(performance.now() - inicio).toBeGreaterThanOrEqual(210);
    expect(comprobaciones).toBe(40);
    expect(() => new TurnosCampana(81)).toThrow();
  });
  it('registra un envío por evento y usa colas de reintento independientes', async () => {
    const canal = new CanalMemoria(),
      registro = new RegistroEnviosMemoria();
    const gestor = new EnviadorCampana(canal, registro);
    const evento = crearEvento(
      'CampanaSolicitada',
      'campanas',
      {
        canal: 'correo',
        destinatario: 'demo@example.invalid',
        plantilla: 'campana',
        variables: {},
      },
      'grupo',
    );
    expect(() => new ValidadorEventos().validar(evento)).not.toThrow();
    await gestor.procesar(evento);
    await gestor.procesar(evento);
    expect(canal.enviados).toHaveLength(1);
    expect(colaDeEspera(1, 'notificaciones.campana')?.cola).toBe(
      'notificaciones.campana.reintento-30s',
    );
    expect(colaDeEspera(1)?.cola).toBe('notificaciones.reintento-30s');
  });
  it('rechaza destinatarios y canales inválidos antes del envío', () => {
    const evento = crearEvento(
      'CampanaSolicitada',
      'campanas',
      { canal: 'desconocido', destinatario: '', plantilla: 'x', variables: {} },
      'grupo',
    );
    expect(() => new ValidadorEventos().validar(evento)).toThrow();
  });
});
describe('ESC-PED-09: un canal nuevo conserva los publicadores', () => {
  it('entrega el mismo PagoConfirmado al canal elegido por preferencias', async () => {
    const pedido = '11111111-1111-4111-8111-111111111111';
    const directorio = new DirectorioMemoria(
      new Map([[pedido, { compradorId: pedido, correo: 'demo@example.invalid' }]]),
    );
    const canal = new CanalMemoria(),
      registro = new RegistroEnviosMemoria();
    const gestor = new Notificador(directorio, canal, registro, {
      activas: async () => [{ codigo: 'push', campoDestino: 'compradorId' }],
    });
    const evento = crearEvento(
      'PagoConfirmado',
      'svc-pagos',
      { pedidoId: pedido, monto: '10.00' },
      'grupo',
    );
    await gestor.procesar(evento);
    await gestor.procesar(evento);
    expect(canal.enviados).toHaveLength(1);
    expect(canal.enviados[0]).toMatchObject({
      canal: 'push',
      destinatario: pedido,
      plantilla: 'pago_confirmado',
    });
  });
});
