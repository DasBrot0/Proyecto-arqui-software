import { useEffect, useRef, useState } from 'react';
import { urlTiempoReal, type MensajeTiempoReal } from '../servicios/api';

export type EstadoConexion = 'conectando' | 'conectado' | 'reconectando';

// Espera creciente entre reconexiones: 1 s, 2 s, 4 s… hasta 30 s, con algo de azar para que miles
// de paneles no reconecten a la vez tras una caída (ESC-TRE-02: reconexión en 30 s o menos).
export function esperaReconexion(intento: number, azar: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** intento);
  return Math.round(base * (0.8 + 0.2 * azar()));
}

const PING_MS = 5 * 60 * 1000; // {"accion":"ping"} cada 5 min renueva el registro de 2 h

// View-model de la conexión en vivo (ADR-TRE-01). El aviso solo adelanta la actualización: al
// conectar (y al reconectar) se llama a alConectar para recargar el estado por REST, así un
// aviso perdido durante el corte no deja la pantalla desactualizada.
export function useTiempoReal(
  usuarioId: string,
  alMensaje: (m: MensajeTiempoReal) => void,
  alConectar?: () => void,
): EstadoConexion {
  const [estado, setEstado] = useState<EstadoConexion>('conectando');
  // Las funciones más recientes, sin reabrir la conexión en cada render
  const manejadores = useRef({ alMensaje, alConectar });
  manejadores.current = { alMensaje, alConectar };

  useEffect(() => {
    let socket: WebSocket | null = null;
    let intento = 0;
    let ping: ReturnType<typeof setInterval> | undefined;
    let reintento: ReturnType<typeof setTimeout> | undefined;
    let cerrado = false;

    const conectar = () => {
      socket = new WebSocket(urlTiempoReal(usuarioId));
      socket.onopen = () => {
        intento = 0;
        setEstado('conectado');
        manejadores.current.alConectar?.();
        ping = setInterval(() => socket?.send(JSON.stringify({ accion: 'ping' })), PING_MS);
      };
      socket.onmessage = (e) => {
        try {
          const m = JSON.parse(String(e.data)) as MensajeTiempoReal;
          if (m && typeof m.tipo === 'string') manejadores.current.alMensaje(m);
        } catch {
          // mensaje que no es JSON: se ignora
        }
      };
      socket.onclose = () => {
        clearInterval(ping);
        if (cerrado) return;
        setEstado('reconectando');
        reintento = setTimeout(conectar, esperaReconexion(intento++));
      };
    };

    conectar();
    return () => {
      cerrado = true;
      clearInterval(ping);
      clearTimeout(reintento);
      socket?.close();
    };
  }, [usuarioId]);

  return estado;
}
