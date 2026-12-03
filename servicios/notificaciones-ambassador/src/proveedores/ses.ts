import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { ErrorProveedor, type Mensaje, type ProveedorMensajeria } from '../dominio/mensaje';

export class CorreoSes implements ProveedorMensajeria {
  readonly nombre = 'amazon-ses';
  constructor(
    private readonly remitente: string,
    private readonly cliente = new SESv2Client({ maxAttempts: 1 }),
  ) {}

  async enviar(m: Mensaje, signal?: AbortSignal) {
    try {
      const respuesta = await this.cliente.send(
        new SendEmailCommand({
          FromEmailAddress: this.remitente,
          Destination: { ToAddresses: [m.destinatario] },
          Content: {
            Template: { TemplateName: m.plantilla, TemplateData: JSON.stringify(m.datos) },
          },
        }),
        { abortSignal: signal },
      );
      if (!respuesta.MessageId) throw new ErrorProveedor('SES omitió MessageId', true);
      return { proveedorMensajeId: respuesta.MessageId };
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status)
        throw new ErrorProveedor(
          'SES respondió ' + status,
          status === 429 || status === 408 || status >= 500,
          status,
        );
      throw err;
    }
  }
}
