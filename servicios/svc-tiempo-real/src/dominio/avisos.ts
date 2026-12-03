import type { EventoDominio } from './eventos';
import {
  NoAutorizadoError,
  SolicitudInvalidaError,
  type CanalTiempoReal,
  type MensajeTiempoReal,
  type RegistroConexiones,
  type VerificadorIdentidad,
} from './puertos';

// Eventos que se avisan en vivo (cola tiempo-real.eventos)
export const EVENTOS_AVISADOS = [
  'SubpedidoCreado',
  'PagoConfirmado',
  'DisputaAbierta',
  'DisputaResuelta',
] as const;

const CONEXION = /^[A-Za-z0-9_=+\-/.]{1,128}$/;

function exigirConexion(connectionId: unknown): string {
  if (typeof connectionId !== 'string' || !CONEXION.test(connectionId)) {
    throw new SolicitudInvalidaError('connectionId inválido');
  }
  return connectionId;
}

// Destinatarios por evento (8.3): SubpedidoCreado → vendedorId; PagoConfirmado → vendedorIds (si
// falta, el aviso se descarta); disputas → vendedorId y compradorId.
export function destinatarios(evento: EventoDominio): string[] {
  const d = evento.datos as Record<string, unknown>;
  const ids: unknown[] = [];
  switch (evento.tipo) {
    case 'SubpedidoCreado':
      ids.push(d.vendedorId);
      break;
    case 'PagoConfirmado':
      if (Array.isArray(d.vendedorIds)) ids.push(...d.vendedorIds);
      break;
    case 'DisputaAbierta':
    case 'DisputaResuelta':
      ids.push(d.vendedorId, d.compradorId);
      break;
  }
  return [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))];
}

export function aMensaje(evento: EventoDominio): MensajeTiempoReal {
  return {
    tipo: evento.tipo,
    datos: evento.datos as Record<string, unknown>,
    ocurridoEn: evento.ocurridoEn,
  };
}

export interface ResultadoDifusion {
  destinatarios: number;
  enviados: number;
  desconectadas: number;
  fallidos: number;
}

// Casos de uso: registro de conexiones ($connect, $disconnect, ping) y difusión de avisos.
// Sin tabla evento_procesado: un duplicado solo repite un aviso efímero (la pantalla recarga por
// REST), así que no compensa una escritura por evento.
export class AvisosTiempoReal {
  constructor(
    private readonly registro: RegistroConexiones,
    private readonly canal: CanalTiempoReal,
    private readonly identidad: VerificadorIdentidad,
    private readonly alFallarEnvio: (err: unknown) => void = () => {},
  ) {}

  // $connect: valida la identidad (401 si no) y registra la conexión del usuario
  async conectar(
    connectionId: unknown,
    credenciales: { token?: string; usuarioId?: string },
  ): Promise<string> {
    const id = exigirConexion(connectionId);
    let usuarioId: string;
    try {
      usuarioId = await this.identidad.usuarioDe(credenciales);
    } catch (err) {
      throw new NoAutorizadoError(`Conexión rechazada: ${(err as Error).message}`);
    }
    await this.registro.registrar(id, usuarioId);
    return usuarioId;
  }

  async desconectar(connectionId: unknown): Promise<void> {
    await this.registro.eliminar(exigirConexion(connectionId));
  }

  // ping cada 5 min desde la web: renueva el vencimiento de 2 h
  async ping(connectionId: unknown): Promise<boolean> {
    return this.registro.renovar(exigirConexion(connectionId));
  }

  async difundir(evento: EventoDominio): Promise<ResultadoDifusion> {
    const usuarios = destinatarios(evento);
    const r: ResultadoDifusion = {
      destinatarios: usuarios.length,
      enviados: 0,
      desconectadas: 0,
      fallidos: 0,
    };
    if (!usuarios.length) return r;
    const mensaje = aMensaje(evento);
    for (const usuarioId of usuarios) {
      // Solo las conexiones de ese usuario (ESC-TRE-03)
      for (const connectionId of await this.registro.conexionesDe(usuarioId)) {
        try {
          if ((await this.canal.enviar(connectionId, mensaje)) === 'enviado') {
            r.enviados++;
          } else {
            r.desconectadas++;
            await this.registro.eliminar(connectionId); // 410 Gone
          }
        } catch (err) {
          // Una conexión que falla no detiene a las demás ni reintenta el evento (aviso efímero)
          r.fallidos++;
          this.alFallarEnvio(err);
        }
      }
    }
    return r;
  }
}
