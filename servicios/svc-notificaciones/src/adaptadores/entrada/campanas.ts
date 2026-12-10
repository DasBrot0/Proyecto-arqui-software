import type { ConfirmChannel } from 'amqplib';
import type { EnviadorCampana } from '../../dominio/campanas';
import type { ValidadorEventos } from '../salida/mensajeria/validador-eventos';
import { iniciarConsumidor } from './consumidor-eventos';
import { contarNotificacion } from '../../observabilidad/metricas';

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Un limitador por tarea compartido por todos los mensajes de campaÃ±a.
export class TurnosCampana {
  private siguiente = 0;
  private turno = Promise.resolve();
  constructor(private readonly porSegundo = 80) {
    if (!Number.isFinite(porSegundo) || porSegundo <= 0 || porSegundo > 80)
      throw new Error('Tasa de campaÃ±as invÃ¡lida (1 a 80)');
  }
  esperar(ceder: () => Promise<void> = async () => {}) {
    const turno = this.turno.then(async () => {
      await ceder();
      await esperar(Math.max(0, this.siguiente - performance.now()));
      await ceder();
      this.siguiente = performance.now() + 1000 / this.porSegundo;
    });
    this.turno = turno.catch(() => {});
    return turno;
  }
}
export async function iniciarCampanas(
  canal: ConfirmChannel,
  enviador: EnviadorCampana,
  validador: ValidadorEventos,
  prioridad: { activas: number },
) {
  const turnos = new TurnosCampana(Number(process.env.CAMPANAS_POR_SEGUNDO ?? 80));
  await iniciarConsumidor(canal, {
    cola: 'notificaciones.campana',
    validador,
    prefetch: 10,
    manejadores: {
      CampanaSolicitada: async (evento) => {
        await turnos.esperar();
        // Cede capacidad a los mensajes de compra, tambiÃ©n cuando los dos consumidores estÃ¡n ocupados.
        while (
          prioridad.activas ||
          (await canal.checkQueue('notificaciones.transaccional')).messageCount > 0
        )
          await esperar(25);
        try {
          await enviador.procesar(evento);
          contarNotificacion(evento.tipo, 'ok', 1);
        } catch (error) {
          contarNotificacion(evento.tipo, 'error', 1);
          throw error;
        }
      },
    },
  });
}
