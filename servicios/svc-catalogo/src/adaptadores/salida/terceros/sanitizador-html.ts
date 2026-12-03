import sanitizeHtml from 'sanitize-html';
import type { Sanitizador } from '../../../dominio/puertos';

// ADR-TAC-CAT-06: solo p, br, strong, em, ul, ol y li, sin atributos.
export class SanitizadorHtml implements Sanitizador {
  limpiar(html: string): string {
    return sanitizeHtml(html, {
      allowedTags: ['p', 'br', 'strong', 'em', 'ul', 'ol', 'li'],
      allowedAttributes: {},
    }).trim();
  }
}
