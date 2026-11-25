import type { EventoDominio, Outbox, RegistroEventosProcesados } from '../../../dominio/eventos';
import type { ValidadorEventos } from '../mensajeria/validador-eventos';

// Adaptadores en memoria para pruebas y desarrollo sin Docker.
export class OutboxMemoria implements Outbox {
  readonly eventos: EventoDominio[] = [];

  constructor(private readonly validador?: ValidadorEventos) {}

  async agregar(evento: EventoDominio): Promise<void> {
    this.validador?.validar(evento);
    this.eventos.push(evento);
  }

  deTipo(tipo: string): EventoDominio[] {
    return this.eventos.filter((e) => e.tipo === tipo);
  }
}

export class RegistroEventosProcesadosMemoria implements RegistroEventosProcesados {
  private readonly procesados = new Set<string>();

  async registrar(eventId: string): Promise<boolean> {
    if (this.procesados.has(eventId)) return false;
    this.procesados.add(eventId);
    return true;
  }
}
