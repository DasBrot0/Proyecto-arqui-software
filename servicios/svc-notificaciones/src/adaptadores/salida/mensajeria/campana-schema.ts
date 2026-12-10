// Mensaje privado del worker de campañas. Los productores de eventos de compra no cambian.
export const ESQUEMA_CAMPANA = {
  type: 'object',
  additionalProperties: false,
  required: ['eventId', 'tipo', 'version', 'ocurridoEn', 'productor', 'correlationId', 'datos'],
  properties: {
    eventId: { type: 'string', format: 'uuid' },
    tipo: { const: 'CampanaSolicitada' },
    version: { const: 1 },
    ocurridoEn: { type: 'string', format: 'date-time' },
    productor: { const: 'campanas' },
    correlationId: { type: 'string', minLength: 1 },
    datos: {
      type: 'object',
      additionalProperties: false,
      required: ['canal', 'destinatario', 'plantilla', 'variables'],
      properties: {
        canal: { type: 'string', enum: ['correo', 'whatsapp', 'push'] },
        destinatario: { type: 'string', minLength: 1, maxLength: 200 },
        plantilla: { type: 'string', minLength: 1, maxLength: 200 },
        variables: { type: 'object', additionalProperties: { type: 'string' } },
      },
    },
  },
};
