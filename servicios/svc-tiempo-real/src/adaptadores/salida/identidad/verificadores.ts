import { CognitoJwtVerifier } from 'aws-jwt-verify';
import type { VerificadorIdentidad } from '../../../dominio/puertos';

// ESC-TRE-03 (seguridad, ADR-TRE-01): solo se conectan usuarios con identidad válida.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Subconjunto del verificador de aws-jwt-verify (permite probarlo sin Cognito)
export interface VerificadorJwt {
  verify(token: string): Promise<{ sub: string }>;
}

// $connect en AWS: la web abre wss://…?token=<JWT>. Las WebSocket API no tienen autorizador JWT,
// así que la integración valida aquí firma (JWKS del user pool), emisor, audiencia (client id) y
// vencimiento. El usuario es el `sub` del token.
export class VerificadorCognito implements VerificadorIdentidad {
  private readonly verificador: VerificadorJwt;

  constructor(userPoolId: string, clientId: string, verificador?: VerificadorJwt) {
    this.verificador =
      verificador ??
      (CognitoJwtVerifier.create({
        userPoolId,
        clientId,
        tokenUse: null,
      }) as unknown as VerificadorJwt);
  }

  async usuarioDe({ token }: { token?: string }): Promise<string> {
    if (!token) throw new Error('Falta el token');
    const { sub } = await this.verificador.verify(token);
    return sub;
  }
}

// Local (docker compose): confía en ?usuarioId=, igual que los demás servicios confían en el
// X-Usuario-Id que en AWS pone el API Gateway.
export class VerificadorLocal implements VerificadorIdentidad {
  async usuarioDe({ usuarioId }: { usuarioId?: string }): Promise<string> {
    if (!usuarioId || !UUID.test(usuarioId)) throw new Error('Falta usuarioId o no es un UUID');
    return usuarioId.toLowerCase();
  }
}
