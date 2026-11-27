import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTACHMENT_CACHE_TTL_MS,
  saveAttachmentsToCache,
  loadAttachmentsFromCache,
  deleteAttachmentsFromCache,
  clearAttachmentCache,
  pruneExpiredAttachments,
  collectMissingAttachmentIds,
  hydrateAttachmentsList,
  hydrateConversationAttachments,
  hydrateTicketAttachments
} from '../src/services/attachmentCacheService.js';

/**
 * Simulador liviano en memoria de IndexedDB para pruebas unitarias en Node.js
 */
function createMockIndexedDbFactory(initialRecords = []) {
  const storeMap = new Map();
  for (const rec of initialRecords) {
    storeMap.set(rec.id, { ...rec });
  }

  function createRequest(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try {
        executor(req);
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req;
  }

  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    transaction: (_storeName, mode) => {
      const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
      let pendingOps = 0;
      const scheduleComplete = () => {
        if (pendingOps === 0) {
          queueMicrotask(() => tx.oncomplete?.());
        }
      };

      const objectStore = {
        put: (record) => {
          pendingOps += 1;
          return createRequest((req) => {
            storeMap.set(record.id, { ...record });
            req.result = record.id;
            req.onsuccess?.({ target: req });
            pendingOps -= 1;
            scheduleComplete();
          });
        },
        get: (id) => {
          pendingOps += 1;
          return createRequest((req) => {
            req.result = storeMap.has(id) ? { ...storeMap.get(id) } : undefined;
            req.onsuccess?.({ target: req });
            pendingOps -= 1;
            scheduleComplete();
          });
        },
        delete: (id) => {
          pendingOps += 1;
          return createRequest((req) => {
            storeMap.delete(id);
            req.result = undefined;
            req.onsuccess?.({ target: req });
            pendingOps -= 1;
            scheduleComplete();
          });
        },
        clear: () => {
          pendingOps += 1;
          return createRequest((req) => {
            storeMap.clear();
            req.result = undefined;
            req.onsuccess?.({ target: req });
            pendingOps -= 1;
            scheduleComplete();
          });
        },
        getAll: () => {
          pendingOps += 1;
          return createRequest((req) => {
            req.result = Array.from(storeMap.values()).map((r) => ({ ...r }));
            req.onsuccess?.({ target: req });
            pendingOps -= 1;
            scheduleComplete();
          });
        }
      };

      tx.objectStore = () => {
        if (mode !== 'readonly' && mode !== 'readwrite') {
          throw new Error(`Modo inválido: ${mode}`);
        }
        return objectStore;
      };

      return tx;
    }
  };

  return {
    storeMap,
    open: () =>
      createRequest((req) => {
        req.result = db;
        req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      })
  };
}

describe('attachmentCacheService — Persistencia temporal en IndexedDB y Rehidratación (TDD)', () => {
  describe('Degradación segura sin IndexedDB y entradas límite', () => {
    test('no falla cuando indexedDB no está disponible o recibe entradas nulas/inválidas', async () => {
      assert.equal(await saveAttachmentsToCache(null, { indexedDbFactory: null }), 0);
      assert.equal(await saveAttachmentsToCache([], { indexedDbFactory: null }), 0);
      assert.equal(
        await saveAttachmentsToCache([{ id: 'a1', dataUrl: 'data:image/png;base64,AA' }], {
          indexedDbFactory: null
        }),
        0
      );

      const loaded = await loadAttachmentsFromCache(['a1'], { indexedDbFactory: null });
      assert.ok(loaded instanceof Map);
      assert.equal(loaded.size, 0);

      await deleteAttachmentsFromCache(null, { indexedDbFactory: null });
      await clearAttachmentCache({ indexedDbFactory: null });
      assert.equal(await pruneExpiredAttachments({ indexedDbFactory: null }), 0);
    });

    test('ignora adjuntos sin id o sin payload (dataUrl/base64) al guardar', async () => {
      const mockDb = createMockIndexedDbFactory();
      const count = await saveAttachmentsToCache(
        [
          null,
          {},
          { id: '', dataUrl: 'data:image/png;base64,AA' },
          { id: 'only_meta', name: 'x.png' },
          { id: 'valid_1', dataUrl: 'data:image/png;base64,AAA', base64: 'AAA', mimeType: 'image/png' }
        ],
        { indexedDbFactory: mockDb, nowFn: () => 1000 }
      );

      assert.equal(count, 1);
      assert.equal(mockDb.storeMap.size, 1);
      assert.equal(mockDb.storeMap.get('valid_1').savedAt, 1000);
    });
  });

  describe('Ciclo de vida: guardar, cargar, expirar (TTL), eliminar y limpiar', () => {
    test('guarda, carga vigentes e ignora registros expirados según ttlMs', async () => {
      const now = 10_000_000;
      const mockDb = createMockIndexedDbFactory([
        {
          id: 'expired_1',
          dataUrl: 'data:image/png;base64,OLD',
          base64: 'OLD',
          mimeType: 'image/png',
          savedAt: now - ATTACHMENT_CACHE_TTL_MS - 1000
        }
      ]);

      await saveAttachmentsToCache(
        {
          id: 'fresh_1',
          dataUrl: 'data:image/png;base64,NEW',
          base64: 'NEW',
          mimeType: 'image/png'
        },
        { indexedDbFactory: mockDb, nowFn: () => now }
      );

      const loaded = await loadAttachmentsFromCache(['fresh_1', 'expired_1', 'missing_1', null], {
        indexedDbFactory: mockDb,
        nowFn: () => now
      });

      assert.equal(loaded.size, 1);
      assert.equal(loaded.get('fresh_1').dataUrl, 'data:image/png;base64,NEW');
      assert.equal(loaded.has('expired_1'), false);
    });

    test('pruneExpiredAttachments elimina únicamente los registros vencidos', async () => {
      const now = 50_000_000;
      const mockDb = createMockIndexedDbFactory([
        { id: 'old_a', dataUrl: 'data:image/png;base64,1', savedAt: now - ATTACHMENT_CACHE_TTL_MS - 500 },
        { id: 'fresh_b', dataUrl: 'data:image/png;base64,2', savedAt: now - 1000 }
      ]);

      const pruned = await pruneExpiredAttachments({ indexedDbFactory: mockDb, nowFn: () => now });
      assert.equal(pruned, 1);
      assert.equal(mockDb.storeMap.has('old_a'), false);
      assert.equal(mockDb.storeMap.has('fresh_b'), true);
    });

    test('deleteAttachmentsFromCache elimina IDs puntuales y clearAttachmentCache vacía todo', async () => {
      const mockDb = createMockIndexedDbFactory([
        { id: 'a', dataUrl: 'data:image/png;base64,1', savedAt: 1000 },
        { id: 'b', dataUrl: 'data:image/png;base64,2', savedAt: 1000 }
      ]);

      await deleteAttachmentsFromCache(['a'], { indexedDbFactory: mockDb });
      assert.equal(mockDb.storeMap.has('a'), false);
      assert.equal(mockDb.storeMap.has('b'), true);

      await clearAttachmentCache({ indexedDbFactory: mockDb });
      assert.equal(mockDb.storeMap.size, 0);
    });
  });

  describe('Helpers puros de recolección y rehidratación sin mutación ni re-renders innecesarios', () => {
    test('collectMissingAttachmentIds recolecta IDs únicos sin dataUrl en conversación, ticket y pendientes', () => {
      const ids = collectMissingAttachmentIds({
        conversation: [
          {
            role: 'user',
            text: 'hola',
            attachments: [
              { id: 'att_1', name: '1.png' }, // falta dataUrl
              { id: 'att_2', name: '2.png', dataUrl: 'data:image/png;base64,OK' } // ya hidratado
            ]
          }
        ],
        ticket: {
          attachments: [
            { id: 'att_1', name: '1.png' }, // duplicado
            { id: 'att_3', name: '3.png' }
          ]
        },
        pendingAttachments: [{ id: 'att_4', name: '4.png' }, null]
      });

      assert.deepEqual(ids, ['att_1', 'att_3', 'att_4']);
    });

    test('hydrateAttachmentsList, hydrateConversationAttachments y hydrateTicketAttachments conservan referencia si nada cambia', () => {
      const cacheMap = new Map([
        ['att_1', { id: 'att_1', dataUrl: 'data:image/png;base64,HYD1', base64: 'HYD1', mimeType: 'image/png' }]
      ]);

      const alreadyHydrated = [{ id: 'att_2', dataUrl: 'data:image/png;base64,READY' }];
      assert.equal(hydrateAttachmentsList(alreadyHydrated, cacheMap), alreadyHydrated);

      const conv = [
        { role: 'user', text: 'msg', attachments: [{ id: 'att_1', name: '1.png', sizeKb: 50 }] },
        { role: 'ai', text: 'ok' }
      ];
      const hydratedConv = hydrateConversationAttachments(conv, cacheMap);
      assert.notEqual(hydratedConv, conv);
      assert.equal(hydratedConv[0].attachments[0].dataUrl, 'data:image/png;base64,HYD1');
      assert.equal(hydratedConv[0].attachments[0].base64, 'HYD1');
      // Segunda pasada debe devolver la misma referencia
      assert.equal(hydrateConversationAttachments(hydratedConv, cacheMap), hydratedConv);

      const ticket = { summary: 'Test', attachments: [{ id: 'att_1', name: '1.png' }] };
      const hydratedTicket = hydrateTicketAttachments(ticket, cacheMap);
      assert.notEqual(hydratedTicket, ticket);
      assert.equal(hydratedTicket.attachments[0].dataUrl, 'data:image/png;base64,HYD1');
      assert.equal(hydrateTicketAttachments(hydratedTicket, cacheMap), hydratedTicket);

      assert.equal(hydrateTicketAttachments(null, cacheMap), null);
      assert.deepEqual(hydrateConversationAttachments(null, cacheMap), []);
    });
  });
});
