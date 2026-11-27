import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isRouteAllowed, resolveSafeRoute } from '../src/utils/routeGuard.js';
import { sanitizeTicketForStorage, sanitizeConversationForStorage, sanitizeAttachmentsForStorage } from '../src/utils/storageSanitizers.js';

describe('routeGuard — Control de acceso de rutas admin', () => {
  test('permite rutas admin únicamente cuando userRole es "admin"', () => {
    assert.equal(isRouteAllowed('escalamiento-jira', 'admin'), true);
    assert.equal(isRouteAllowed('migraciones', 'admin'), true);
    assert.equal(resolveSafeRoute('escalamiento-jira', 'admin'), 'escalamiento-jira');
    assert.equal(resolveSafeRoute('migraciones', 'admin'), 'migraciones');
  });

  test('bloquea rutas admin para roles no-admin o nulos y redirige a estudiante-360', () => {
    for (const role of ['user', null, undefined, '', 'guest']) {
      assert.equal(isRouteAllowed('escalamiento-jira', role), false);
      assert.equal(isRouteAllowed('migraciones', role), false);
      assert.equal(resolveSafeRoute('escalamiento-jira', role), 'estudiante-360');
      assert.equal(resolveSafeRoute('migraciones', role), 'estudiante-360');
    }
  });

  test('permite rutas públicas/operativas para cualquier rol autenticado', () => {
    assert.equal(resolveSafeRoute('inscripciones-estudiante', 'user'), 'inscripciones-estudiante');
    assert.equal(resolveSafeRoute('estudiante-360', null), 'estudiante-360');
    assert.equal(resolveSafeRoute('informacion', 'user'), 'informacion');
  });
});

describe('storageSanitizers — Prevención de saturación de localStorage con Base64', () => {
  test('sanitizeTicketForStorage remueve base64 y dataUrl sin mutar el objeto en memoria', () => {
    const ticket = {
      summary: 'Soporte_Estudiante - Error',
      attachments: [
        {
          id: 'att_1',
          name: 'error.png',
          mimeType: 'image/png',
          sizeKb: 320,
          width: 1200,
          height: 800,
          base64: 'AAAABBBBCCCC',
          dataUrl: 'data:image/png;base64,AAAABBBBCCCC'
        }
      ]
    };

    const sanitized = sanitizeTicketForStorage(ticket);
    assert.equal(sanitized.attachments.length, 1);
    assert.equal(sanitized.attachments[0].name, 'error.png');
    assert.equal(sanitized.attachments[0].sizeKb, 320);
    assert.equal('base64' in sanitized.attachments[0], false);
    assert.equal('dataUrl' in sanitized.attachments[0], false);
    assert.equal(ticket.attachments[0].dataUrl, 'data:image/png;base64,AAAABBBBCCCC');
  });

  test('sanitizeConversationForStorage remueve base64 y dataUrl en mensajes y maneja entradas límite', () => {
    const conv = [
      {
        role: 'user',
        text: 'Adjunto captura',
        attachments: [{ id: 'a1', name: 'cap.jpg', sizeKb: 150, base64: 'XYZ', dataUrl: 'data:image/jpeg;base64,XYZ' }]
      },
      { role: 'ai', text: 'Ticket listo' }
    ];

    const sanitized = sanitizeConversationForStorage(conv);
    assert.equal(sanitized.length, 2);
    assert.equal(sanitized[0].attachments[0].name, 'cap.jpg');
    assert.equal('base64' in sanitized[0].attachments[0], false);
    assert.equal('dataUrl' in sanitized[0].attachments[0], false);
    assert.equal(conv[0].attachments[0].base64, 'XYZ');

    assert.equal(sanitizeTicketForStorage(null), null);
    assert.deepEqual(sanitizeConversationForStorage(null), []);
  });

  test('sanitizeAttachmentsForStorage limpia payloads pesados en arreglos de adjuntos pendientes', () => {
    const pending = [
      { id: 'p1', name: 'p1.png', sizeKb: 80, base64: 'ABC', dataUrl: 'data:image/png;base64,ABC' }
    ];
    const sanitized = sanitizeAttachmentsForStorage(pending);
    assert.equal(sanitized.length, 1);
    assert.equal(sanitized[0].id, 'p1');
    assert.equal('base64' in sanitized[0], false);
    assert.equal('dataUrl' in sanitized[0], false);
    assert.deepEqual(sanitizeAttachmentsForStorage(null), []);
  });
});
