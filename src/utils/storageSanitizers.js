function stripAttachmentPayloads(attachments) {
  if (!Array.isArray(attachments)) return attachments;
  return attachments.map((att) => {
    if (!att || typeof att !== 'object') return att;
    const { base64: _b64, dataUrl: _url, ...meta } = att;
    return meta;
  });
}

/**
 * Removes heavy Base64/dataUrl payloads from a standalone attachments list before persisting
 * to localStorage.
 *
 * @param {Array} attachments
 * @returns {Array}
 */
export function sanitizeAttachmentsForStorage(attachments) {
  if (!Array.isArray(attachments)) return [];
  return stripAttachmentPayloads(attachments);
}

/**
 * Removes heavy Base64/dataUrl payloads from ticket attachments before persisting
 * to localStorage to prevent QuotaExceededError while retaining attachment metadata.
 *
 * @param {object|null} ticket
 * @returns {object|null}
 */
export function sanitizeTicketForStorage(ticket) {
  if (!ticket || typeof ticket !== 'object') return ticket;
  if (!Array.isArray(ticket.attachments)) return ticket;
  return {
    ...ticket,
    attachments: stripAttachmentPayloads(ticket.attachments),
  };
}

/**
 * Removes heavy Base64/dataUrl payloads from conversation message attachments
 * before persisting to localStorage.
 *
 * @param {Array} conversation
 * @returns {Array}
 */
export function sanitizeConversationForStorage(conversation) {
  if (!Array.isArray(conversation)) return [];
  return conversation.map((msg) => {
    if (!msg || typeof msg !== 'object' || !Array.isArray(msg.attachments)) return msg;
    return {
      ...msg,
      attachments: stripAttachmentPayloads(msg.attachments),
    };
  });
}
