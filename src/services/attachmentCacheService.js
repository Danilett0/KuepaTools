export const ATTACHMENT_DB_NAME = 'kuepa_jira_attachments_db';
export const ATTACHMENT_DB_VERSION = 1;
export const ATTACHMENT_STORE_NAME = 'attachments';
export const ATTACHMENT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas

function getIndexedDbFactory(options = {}) {
  if ('indexedDbFactory' in options) {
    return options.indexedDbFactory;
  }
  if (typeof window !== 'undefined' && window.indexedDB) {
    return window.indexedDB;
  }
  if (typeof globalThis !== 'undefined' && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
}

function getNow(options = {}) {
  return typeof options.nowFn === 'function' ? options.nowFn() : Date.now();
}

function getTtlMs(options = {}) {
  return typeof options.ttlMs === 'number' && options.ttlMs > 0
    ? options.ttlMs
    : ATTACHMENT_CACHE_TTL_MS;
}

function openAttachmentDb(indexedDbFactory) {
  return new Promise((resolve, reject) => {
    const request = indexedDbFactory.open(ATTACHMENT_DB_NAME, ATTACHMENT_DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = event?.target?.result;
      if (db && !db.objectStoreNames.contains(ATTACHMENT_STORE_NAME)) {
        db.createObjectStore(ATTACHMENT_STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = (event) => resolve(event?.target?.result);
    request.onerror = (event) => reject(event?.target?.error || new Error('No se pudo abrir IndexedDB.'));
  });
}

function hasUsablePayload(att) {
  return Boolean(
    att &&
      typeof att === 'object' &&
      typeof att.id === 'string' &&
      att.id.trim().length > 0 &&
      ((typeof att.dataUrl === 'string' && att.dataUrl.length > 0) ||
        (typeof att.base64 === 'string' && att.base64.length > 0))
  );
}

/**
 * Guarda temporalmente los payloads visuales (dataUrl / base64) de uno o varios adjuntos en IndexedDB.
 *
 * @param {Object|Array<Object>} attachments
 * @param {{ indexedDbFactory?: IDBFactory|null, nowFn?: () => number }} [options={}]
 * @returns {Promise<number>} Cantidad de adjuntos almacenados
 */
export async function saveAttachmentsToCache(attachments, options = {}) {
  const indexedDbFactory = getIndexedDbFactory(options);
  if (!indexedDbFactory || !attachments) return 0;

  const list = Array.isArray(attachments) ? attachments : [attachments];
  const validItems = list.filter(hasUsablePayload);
  if (validItems.length === 0) return 0;

  let db = null;
  try {
    db = await openAttachmentDb(indexedDbFactory);
    const savedAt = getNow(options);

    return await new Promise((resolve, reject) => {
      const tx = db.transaction(ATTACHMENT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ATTACHMENT_STORE_NAME);

      tx.oncomplete = () => {
        db?.close?.();
        resolve(validItems.length);
      };
      tx.onerror = () => {
        db?.close?.();
        reject(tx.error || new Error('Error al guardar adjuntos en IndexedDB.'));
      };
      tx.onabort = () => {
        db?.close?.();
        reject(tx.error || new Error('Transacción abortada al guardar adjuntos.'));
      };

      for (const att of validItems) {
        store.put({
          id: att.id,
          dataUrl: att.dataUrl || null,
          base64: att.base64 || null,
          mimeType: att.mimeType || 'image/png',
          savedAt
        });
      }
    });
  } catch (err) {
    db?.close?.();
    console.warn('No se pudieron cachear capturas en IndexedDB:', err);
    return 0;
  }
}

/**
 * Carga desde IndexedDB los adjuntos vigentes (no expirados) solicitados por ID.
 *
 * @param {Array<string>} ids
 * @param {{ indexedDbFactory?: IDBFactory|null, nowFn?: () => number, ttlMs?: number }} [options={}]
 * @returns {Promise<Map<string, Object>>}
 */
export async function loadAttachmentsFromCache(ids, options = {}) {
  const result = new Map();
  const indexedDbFactory = getIndexedDbFactory(options);
  if (!indexedDbFactory || !Array.isArray(ids) || ids.length === 0) {
    return result;
  }

  const uniqueIds = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim().length > 0))];
  if (uniqueIds.length === 0) return result;

  let db = null;
  try {
    db = await openAttachmentDb(indexedDbFactory);
    const now = getNow(options);
    const ttlMs = getTtlMs(options);

    return await new Promise((resolve) => {
      const tx = db.transaction(ATTACHMENT_STORE_NAME, 'readonly');
      const store = tx.objectStore(ATTACHMENT_STORE_NAME);

      tx.oncomplete = () => {
        db?.close?.();
        resolve(result);
      };
      tx.onerror = () => {
        db?.close?.();
        resolve(result);
      };

      for (const id of uniqueIds) {
        const req = store.get(id);
        req.onsuccess = (event) => {
          const record = event?.target?.result;
          if (!record) return;
          const age = now - (typeof record.savedAt === 'number' ? record.savedAt : 0);
          if (age <= ttlMs) {
            result.set(id, record);
          }
        };
      }
    });
  } catch (err) {
    db?.close?.();
    console.warn('No se pudieron cargar capturas desde IndexedDB:', err);
    return result;
  }
}

/**
 * Elimina de IndexedDB los adjuntos indicados por ID.
 *
 * @param {Array<string>} ids
 * @param {{ indexedDbFactory?: IDBFactory|null }} [options={}]
 * @returns {Promise<void>}
 */
export async function deleteAttachmentsFromCache(ids, options = {}) {
  const indexedDbFactory = getIndexedDbFactory(options);
  if (!indexedDbFactory || !Array.isArray(ids) || ids.length === 0) return;

  const uniqueIds = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim().length > 0))];
  if (uniqueIds.length === 0) return;

  let db = null;
  try {
    db = await openAttachmentDb(indexedDbFactory);
    await new Promise((resolve) => {
      const tx = db.transaction(ATTACHMENT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ATTACHMENT_STORE_NAME);
      tx.oncomplete = () => {
        db?.close?.();
        resolve();
      };
      tx.onerror = () => {
        db?.close?.();
        resolve();
      };
      for (const id of uniqueIds) {
        store.delete(id);
      }
    });
  } catch (err) {
    db?.close?.();
    console.warn('No se pudieron eliminar adjuntos de IndexedDB:', err);
  }
}

/**
 * Limpia por completo el almacenamiento temporal de capturas en IndexedDB.
 *
 * @param {{ indexedDbFactory?: IDBFactory|null }} [options={}]
 * @returns {Promise<void>}
 */
export async function clearAttachmentCache(options = {}) {
  const indexedDbFactory = getIndexedDbFactory(options);
  if (!indexedDbFactory) return;

  let db = null;
  try {
    db = await openAttachmentDb(indexedDbFactory);
    await new Promise((resolve) => {
      const tx = db.transaction(ATTACHMENT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ATTACHMENT_STORE_NAME);
      tx.oncomplete = () => {
        db?.close?.();
        resolve();
      };
      tx.onerror = () => {
        db?.close?.();
        resolve();
      };
      store.clear();
    });
  } catch (err) {
    db?.close?.();
    console.warn('No se pudo limpiar la caché de adjuntos en IndexedDB:', err);
  }
}

/**
 * Elimina de IndexedDB todos los adjuntos cuyo TTL haya expirado.
 *
 * @param {{ indexedDbFactory?: IDBFactory|null, nowFn?: () => number, ttlMs?: number }} [options={}]
 * @returns {Promise<number>} Cantidad de registros eliminados
 */
export async function pruneExpiredAttachments(options = {}) {
  const indexedDbFactory = getIndexedDbFactory(options);
  if (!indexedDbFactory) return 0;

  let db = null;
  try {
    db = await openAttachmentDb(indexedDbFactory);
    const now = getNow(options);
    const ttlMs = getTtlMs(options);

    return await new Promise((resolve) => {
      const tx = db.transaction(ATTACHMENT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ATTACHMENT_STORE_NAME);
      let deletedCount = 0;

      tx.oncomplete = () => {
        db?.close?.();
        resolve(deletedCount);
      };
      tx.onerror = () => {
        db?.close?.();
        resolve(deletedCount);
      };

      const req = store.getAll();
      req.onsuccess = (event) => {
        const records = event?.target?.result;
        if (!Array.isArray(records)) return;
        for (const rec of records) {
          const age = now - (typeof rec?.savedAt === 'number' ? rec.savedAt : 0);
          if (rec?.id && age > ttlMs) {
            store.delete(rec.id);
            deletedCount += 1;
          }
        }
      };
    });
  } catch (err) {
    db?.close?.();
    console.warn('No se pudieron depurar adjuntos expirados de IndexedDB:', err);
    return 0;
  }
}

/**
 * Recolecta los IDs únicos de adjuntos que necesitan rehidratación (sin dataUrl ni base64).
 *
 * @param {{ conversation?: Array<Object>, ticket?: Object|null, pendingAttachments?: Array<Object> }} [state={}]
 * @returns {Array<string>}
 */
export function collectMissingAttachmentIds(state = {}) {
  const ids = new Set();
  const inspectList = (list) => {
    if (!Array.isArray(list)) return;
    for (const att of list) {
      if (!att || typeof att !== 'object' || typeof att.id !== 'string' || !att.id.trim()) continue;
      if (!att.dataUrl && !att.base64) {
        ids.add(att.id);
      }
    }
  };

  if (Array.isArray(state?.conversation)) {
    for (const msg of state.conversation) {
      inspectList(msg?.attachments);
    }
  }
  inspectList(state?.ticket?.attachments);
  inspectList(state?.pendingAttachments);

  return Array.from(ids);
}

/**
 * Rehidrata una lista de adjuntos desde un Map de caché, preservando la referencia original si nada cambió.
 *
 * @param {Array<Object>} attachments
 * @param {Map<string, Object>} cacheMap
 * @returns {Array<Object>}
 */
export function hydrateAttachmentsList(attachments, cacheMap) {
  if (!Array.isArray(attachments) || !(cacheMap instanceof Map) || cacheMap.size === 0) {
    return attachments;
  }

  let changed = false;
  const next = attachments.map((att) => {
    if (!att || typeof att !== 'object' || !att.id || (att.dataUrl && att.base64)) {
      return att;
    }
    const cached = cacheMap.get(att.id);
    if (!cached) return att;

    const nextDataUrl = att.dataUrl || cached.dataUrl || (cached.base64 ? `data:${cached.mimeType || 'image/png'};base64,${cached.base64}` : null);
    const nextBase64 = att.base64 || cached.base64 || (nextDataUrl ? nextDataUrl.split(',')[1] || null : null);

    if (nextDataUrl === att.dataUrl && nextBase64 === att.base64) {
      return att;
    }

    changed = true;
    return {
      ...att,
      mimeType: att.mimeType || cached.mimeType || 'image/png',
      ...(nextDataUrl ? { dataUrl: nextDataUrl } : {}),
      ...(nextBase64 ? { base64: nextBase64 } : {})
    };
  });

  return changed ? next : attachments;
}

/**
 * Rehidrata los adjuntos en todos los mensajes de la conversación sin mutar ni crear nuevas referencias si nada cambió.
 *
 * @param {Array<Object>} conversation
 * @param {Map<string, Object>} cacheMap
 * @returns {Array<Object>}
 */
export function hydrateConversationAttachments(conversation, cacheMap) {
  if (!Array.isArray(conversation)) return [];
  if (!(cacheMap instanceof Map) || cacheMap.size === 0) return conversation;

  let changed = false;
  const next = conversation.map((msg) => {
    if (!msg || typeof msg !== 'object' || !Array.isArray(msg.attachments)) return msg;
    const hydrated = hydrateAttachmentsList(msg.attachments, cacheMap);
    if (hydrated === msg.attachments) return msg;
    changed = true;
    return { ...msg, attachments: hydrated };
  });

  return changed ? next : conversation;
}

/**
 * Rehidrata los adjuntos de un ticket sin mutar ni crear una nueva referencia si nada cambió.
 *
 * @param {Object|null} ticket
 * @param {Map<string, Object>} cacheMap
 * @returns {Object|null}
 */
export function hydrateTicketAttachments(ticket, cacheMap) {
  if (!ticket || typeof ticket !== 'object' || !Array.isArray(ticket.attachments)) {
    return ticket;
  }
  const hydrated = hydrateAttachmentsList(ticket.attachments, cacheMap);
  if (hydrated === ticket.attachments) return ticket;
  return { ...ticket, attachments: hydrated };
}
