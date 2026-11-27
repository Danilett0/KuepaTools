import { MAX_ATTACHMENTS_PER_TICKET } from '../services/imageCompressionService.js';

const DEFAULT_ATTACHMENTS_TEXT = 'Adjunto capturas de pantalla para análisis y documentación del caso.';

/**
 * Recolecta y deduplica las capturas adjuntas de los mensajes anteriores al índice indicado.
 *
 * @param {Array<Object>} conversation
 * @param {number} targetIndex
 * @returns {Array<Object>}
 */
export function collectAttachmentsBeforeIndex(conversation, targetIndex) {
  if (!Array.isArray(conversation) || typeof targetIndex !== 'number' || targetIndex <= 0) {
    return [];
  }

  const collected = [];
  const limit = Math.min(targetIndex, conversation.length);

  for (let i = 0; i < limit; i += 1) {
    const msg = conversation[i];
    if (!msg || !Array.isArray(msg.attachments)) continue;

    for (const att of msg.attachments) {
      if (!att || typeof att !== 'object') continue;
      const isDuplicate = collected.some(
        (existing) =>
          (existing.id && att.id && existing.id === att.id) ||
          (existing.base64 && att.base64 && existing.base64 === att.base64)
      );
      if (!isDuplicate) {
        collected.push(att);
      }
    }
  }

  return collected;
}

/**
 * Prepara el nuevo historial de conversación y el ticket base al editar un mensaje del usuario.
 * Trunca las respuestas posteriores al mensaje editado para regenerar desde ese punto de forma limpia.
 *
 * @param {Array<Object>} conversation
 * @param {number} targetIndex
 * @param {{ text?: string, attachments?: Array<Object>, currentTicket?: Object|null }} [payload={}]
 * @returns {{ updatedConversation: Array<Object>, baseTicket: Object|null, attachmentsToSend: Array<Object>, wasUpdate: boolean }}
 */
export function prepareConversationForMessageEdit(conversation, targetIndex, payload = {}) {
  if (!Array.isArray(conversation) || conversation.length === 0) {
    throw new Error('La conversación está vacía o no es válida.');
  }

  if (
    typeof targetIndex !== 'number' ||
    !Number.isInteger(targetIndex) ||
    targetIndex < 0 ||
    targetIndex >= conversation.length
  ) {
    throw new Error('El índice del mensaje a editar está fuera de rango.');
  }

  const targetMsg = conversation[targetIndex];
  if (!targetMsg || targetMsg.role !== 'user') {
    throw new Error('Solo se pueden editar mensajes del usuario.');
  }

  const rawText = typeof payload?.text === 'string' ? payload.text.trim() : '';
  const rawAttachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
  const normalizedAttachments = rawAttachments
    .filter((att) => att && typeof att === 'object')
    .slice(0, MAX_ATTACHMENTS_PER_TICKET);

  if (!rawText && normalizedAttachments.length === 0) {
    throw new Error('El mensaje editado no puede quedar vacío sin texto ni capturas.');
  }

  const displayText = rawText || DEFAULT_ATTACHMENTS_TEXT;
  const updatedConversation = [
    ...conversation.slice(0, targetIndex),
    {
      ...targetMsg,
      text: displayText,
      attachments: normalizedAttachments
    }
  ];

  const currentTicket = payload?.currentTicket || null;
  let baseTicket = null;
  if (targetIndex > 0 && currentTicket && typeof currentTicket === 'object') {
    baseTicket = {
      ...currentTicket,
      attachments: collectAttachmentsBeforeIndex(conversation, targetIndex)
    };
  }

  return {
    updatedConversation,
    baseTicket,
    attachmentsToSend: normalizedAttachments,
    wasUpdate: baseTicket !== null
  };
}
