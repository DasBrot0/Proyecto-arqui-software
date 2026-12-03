// Puertos del dominio de avisos en vivo (ADR-TRE-01, componentes en 10.3).

// Mensaje que recibe la web: tipo = nombre del evento de dominio
export interface MensajeTiempoReal {
  tipo: string;
  datos: Record<string, unknown>;
  ocurridoEn: string;
}

// Registro de conexiones: Redis `ws:usuario:{usuarioId}` (conjunto de connectionId) y
// `ws:conexion:{connectionId}` (→ usuarioId), con vencimiento de 2 h renovado con ping.
export interface RegistroConexiones {
  registrar(connectionId: string, usuarioId: string): Promise<void>;
  eliminar(connectionId: string): Promise<void>;
  // false si la conexión ya no está registrada
  renovar(connectionId: string): Promise<boolean>;
  conexionesDe(usuarioId: string): Promise<string[]>;
}

// Canal hacia el navegador: API Gateway (POST @connections/{connectionId}) o servidor ws local.
// 'desconectada' = la conexión ya no existe (410 Gone): se borra del registro.
export interface CanalTiempoReal {
  enviar(connectionId: string, mensaje: MensajeTiempoReal): Promise<'enviado' | 'desconectada'>;
}

// Identidad en $connect: valida el JWT de Cognito (las WebSocket API no tienen autorizador JWT);
// en local confía en ?usuarioId=, como X-Usuario-Id en los demás servicios.
export interface VerificadorIdentidad {
  usuarioDe(credenciales: { token?: string; usuarioId?: string }): Promise<string>;
}

export class NoAutorizadoError extends Error {}
export class SolicitudInvalidaError extends Error {}
