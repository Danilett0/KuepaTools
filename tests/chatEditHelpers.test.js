import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  collectAttachmentsBeforeIndex,
  prepareConversationForMessageEdit
} from '../src/utils/chatEditHelpers.js';
import { MAX_ATTACHMENTS_PER_TICKET } from '../src/services/imageCompressionService.js';

describe('chatEditHelpers — Edición de mensajes y adjuntos en chat Jira (TDD)', () => {
  const sampleConversation = [
    {
      role: 'user',
      text: 'Caso inicial del estudiante 023680',
      attachments: [
        { id: 'att_1', name: 'cap1.png', dataUrl: 'data:image/png;base64,AAA', base64: 'AAA', mimeType: 'image/png' },
        { id: 'att_2', name: 'cap2.png', dataUrl: 'data:image/png;base64,BBB', base64: 'BBB', mimeType: 'image/png' }
      ]
    },
    { role: 'ai', text: 'Ticket generado.', isComplete: true },
    {
      role: 'user',
      text: 'Agrego otra captura del log',
      attachments: [
        { id: 'att_3', name: 'cap3.png', dataUrl: 'data:image/png;base64,CCC', base64: 'CCC', mimeType: 'image/png' }
      ]
    },
    { role: 'ai', text: 'Ticket actualizado.', isComplete: true }
  ];

  const sampleTicket = {
    summary: 'Soporte_Estudiante - Error entregable',
    sections: { context: 'Contexto', validationData: 'INC: 23680', expectedResult: 'Esperado' },
    attachments: [
      { id: 'att_1', name: 'cap1.png', dataUrl: 'data:image/png;base64,AAA' },
      { id: 'att_2', name: 'cap2.png', dataUrl: 'data:image/png;base64,BBB' },
      { id: 'att_3', name: 'cap3.png', dataUrl: 'data:image/png;base64,CCC' }
    ]
  };

  describe('collectAttachmentsBeforeIndex', () => {
    test('devuelve arreglo vacío para entradas nulas, no-array o índice <= 0', () => {
      assert.deepEqual(collectAttachmentsBeforeIndex(null, 1), []);
      assert.deepEqual(collectAttachmentsBeforeIndex(undefined, 1), []);
      assert.deepEqual(collectAttachmentsBeforeIndex('invalid', 1), []);
      assert.deepEqual(collectAttachmentsBeforeIndex(sampleConversation, 0), []);
      assert.deepEqual(collectAttachmentsBeforeIndex(sampleConversation, -2), []);
    });

    test('recolecta y deduplica adjuntos de mensajes previos al índice indicado', () => {
      const duplicatedConv = [
        sampleConversation[0],
        {
          role: 'user',
          text: 'Repetido',
          attachments: [sampleConversation[0].attachments[0]]
        },
        sampleConversation[2]
      ];
      const result = collectAttachmentsBeforeIndex(duplicatedConv, 2);
      assert.equal(result.length, 2);
      assert.deepEqual(result.map((a) => a.id), ['att_1', 'att_2']);
    });
  });

  describe('prepareConversationForMessageEdit — validaciones y casos límite', () => {
    test('rechaza conversaciones nulas, vacías o índices fuera de rango / no enteros', () => {
      assert.throws(() => prepareConversationForMessageEdit(null, 0, { text: 'hola' }), /conversación/i);
      assert.throws(() => prepareConversationForMessageEdit([], 0, { text: 'hola' }), /conversación/i);
      assert.throws(() => prepareConversationForMessageEdit(sampleConversation, -1, { text: 'hola' }), /índice/i);
      assert.throws(() => prepareConversationForMessageEdit(sampleConversation, 99, { text: 'hola' }), /índice/i);
      assert.throws(() => prepareConversationForMessageEdit(sampleConversation, 1.5, { text: 'hola' }), /índice/i);
    });

    test('rechaza editar mensajes que no pertenecen al usuario (rol ai)', () => {
      assert.throws(
        () => prepareConversationForMessageEdit(sampleConversation, 1, { text: 'editado' }),
        /solo se pueden editar mensajes del usuario/i
      );
    });

    test('rechaza guardar un mensaje vacío sin texto ni imágenes adjuntas', () => {
      assert.throws(
        () => prepareConversationForMessageEdit(sampleConversation, 0, { text: '   ', attachments: [] }),
        /no puede quedar vacío/i
      );
      assert.throws(
        () => prepareConversationForMessageEdit(sampleConversation, 0, { text: null, attachments: null }),
        /no puede quedar vacío/i
      );
    });

    test('al editar el mensaje inicial (índice 0), trunca respuestas posteriores, reinicia baseTicket a null y elimina imágenes quitadas', () => {
      const edited = prepareConversationForMessageEdit(sampleConversation, 0, {
        text: '  Caso corregido del estudiante 023680  ',
        attachments: [sampleConversation[0].attachments[0]], // quitó att_2
        currentTicket: sampleTicket
      });

      assert.equal(edited.updatedConversation.length, 1);
      assert.equal(edited.updatedConversation[0].text, 'Caso corregido del estudiante 023680');
      assert.equal(edited.updatedConversation[0].attachments.length, 1);
      assert.equal(edited.updatedConversation[0].attachments[0].id, 'att_1');
      assert.equal(edited.baseTicket, null);
      assert.equal(edited.wasUpdate, false);
      assert.equal(edited.attachmentsToSend.length, 1);
    });

    test('al editar un mensaje posterior (índice 2), conserva adjuntos previos y reemplaza los del mensaje editado en baseTicket', () => {
      const newAtt = { id: 'att_4', name: 'cap4.png', dataUrl: 'data:image/png;base64,DDD', base64: 'DDD', mimeType: 'image/png' };
      const edited = prepareConversationForMessageEdit(sampleConversation, 2, {
        text: 'Cambio la captura por cap4',
        attachments: [newAtt], // quitó att_3 y puso att_4
        currentTicket: sampleTicket
      });

      assert.equal(edited.updatedConversation.length, 3);
      assert.equal(edited.updatedConversation[2].text, 'Cambio la captura por cap4');
      assert.deepEqual(edited.updatedConversation[2].attachments.map((a) => a.id), ['att_4']);
      assert.equal(edited.wasUpdate, true);
      assert.ok(edited.baseTicket);
      // baseTicket solo debe conservar att_1 y att_2 (los previos al índice 2), NO att_3
      assert.deepEqual(edited.baseTicket.attachments.map((a) => a.id), ['att_1', 'att_2']);
      assert.deepEqual(edited.attachmentsToSend.map((a) => a.id), ['att_4']);
    });

    test('usa texto descriptivo por defecto cuando el usuario deja solo imágenes y limpia tipos inesperados', () => {
      const extraAttachments = Array.from({ length: MAX_ATTACHMENTS_PER_TICKET + 2 }, (_, idx) => ({
        id: `extra_${idx}`,
        name: `img_${idx}.png`,
        dataUrl: `data:image/png;base64,X${idx}`
      }));

      const edited = prepareConversationForMessageEdit(sampleConversation, 0, {
        text: 12345, // tipo inesperado no string
        attachments: [null, 'invalido', ...extraAttachments],
        currentTicket: sampleTicket
      });

      assert.equal(
        edited.updatedConversation[0].text,
        'Adjunto capturas de pantalla para análisis y documentación del caso.'
      );
      assert.equal(edited.attachmentsToSend.length, MAX_ATTACHMENTS_PER_TICKET);
    });
  });
});
