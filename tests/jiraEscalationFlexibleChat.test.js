import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as jiraService from '../src/services/jiraEscalationService.js';

describe('Jira Escalation — Extracción segura de identificadores (sin falsos positivos en temas visuales/generales)', () => {
  test('extractEscalationLookupCandidates ignora números de diseño, HTTP, años y puertos en tickets visuales o generales', () => {
    assert.equal(typeof jiraService.extractEscalationLookupCandidates, 'function');

    const visualText =
      'El modal de calificaciones se corta en 1200px y padding 16px, muestra error 500 y 404 en el año 2026 en localhost:3000 con color #12a383 y 25 filas al 100%.';

    const result = jiraService.extractEscalationLookupCandidates(visualText);
    assert.deepEqual(result.candidateIds, []);
    assert.deepEqual(result.explicitStudentIds, []);
  });

  test('extractEscalationLookupCandidates detecta INC explícitos, cédulas y ObjectIds de 24 hex sin mezclar ruido', () => {
    const mixedText =
      'Caso visual en tabla (error 500), también afecta al estudiante INC-45281, C.C. 1028885011 y registro 64fa8b29c1234567890abcde.';

    const result = jiraService.extractEscalationLookupCandidates(mixedText);
    assert.ok(result.candidateIds.includes('45281'));
    assert.ok(result.candidateIds.includes('1028885011'));
    assert.ok(result.candidateIds.includes('64fa8b29c1234567890abcde'));
    assert.equal(result.candidateIds.includes('500'), false);

    assert.ok(result.explicitStudentIds.includes('45281'));
    assert.ok(result.explicitStudentIds.includes('1028885011'));
    assert.ok(result.explicitStudentIds.includes('64fa8b29c1234567890abcde'));
  });

  test('extractEscalationLookupCandidates maneja entradas nulas, vacías o tipos inesperados', () => {
    for (const input of [null, undefined, '', '   ', 12345, {}]) {
      const res = jiraService.extractEscalationLookupCandidates(input);
      assert.deepEqual(res, { candidateIds: [], explicitStudentIds: [] });
    }
  });
});

describe('Jira Escalation — Prompt flexible, cero invención y chat incremental con IDs', () => {
  test('no consulta BD ni inyecta "estudiante no encontrado" en casos visuales con números de UI/HTTP', async () => {
    const originalFetch = global.fetch;
    let capturedPayload = null;
    let findUserCalls = 0;

    global.fetch = async (_url, init) => {
      capturedPayload = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      status: 'COMPLETE',
                      friendlyMessage: 'Ticket visual generado sin requerir ID.',
                      ticket: {
                        summary: 'Soporte_Estudiante - Botón superpuesto en vista de notas en resolución 1200px',
                        extractedEntities: [],
                        sections: {
                          context: 'El botón de guardar queda oculto en pantallas de 1200px.',
                          validationData: 'Alcance: Ajuste visual en interfaz (sin ID de estudiante asociado).',
                          expectedResult: 'El botón debe mantenerse visible y alineado.'
                        }
                      }
                    })
                  }
                ]
              }
            }
          ]
        })
      };
    };

    try {
      const result = await jiraService.processJiraEscalation(
        [{ role: 'user', text: 'El botón de guardar se ve cortado a 16px en pantallas 1200px y a veces sale 500' }],
        'fake-api-key',
        {
          findUserFn: async () => {
            findUserCalls++;
            return null;
          }
        }
      );

      assert.equal(findUserCalls, 0);
      assert.equal(result.status, 'COMPLETE');
      assert.equal(result.ticket.extractedEntities.length, 0);

      const sysText = capturedPayload.systemInstruction.parts[0].text;
      const userPromptText = capturedPayload.contents[0].parts[0].text;

      // No debe inyectar ruido de estudiante no encontrado ni exigir IDs
      assert.equal(userPromptText.includes('NO se encontró ningún estudiante'), false);
      assert.ok(/PROHIBIDO\s+terminantemente\s+inventar/i.test(sysText));
      assert.ok(/visual|sin.*id/i.test(sysText));
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('cuando el usuario complementa en un turno posterior con un ID real, hidrata BD e inyecta el contexto en el último turno', async () => {
    const originalFetch = global.fetch;
    let capturedPayload = null;
    const lookedUpIds = [];

    global.fetch = async (_url, init) => {
      capturedPayload = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      status: 'COMPLETE',
                      friendlyMessage: 'He complementado el ticket con los datos del estudiante INC 45281.',
                      ticket: {
                        summary: 'Soporte_Estudiante - Botón de guardar oculto y error al guardar nota',
                        extractedEntities: [
                          { type: 'inc', label: 'INC', value: '45281' },
                          { type: 'mongo_id', label: 'MongoID', value: '64fa8b29c1234567890abcde' }
                        ],
                        sections: {
                          context: 'El botón de guardar se oculta visualmente en la vista de notas.',
                          validationData: 'Estudiante: Ana López | INC: 45281 | MongoID: 64fa8b29c1234567890abcde',
                          expectedResult: 'Permitir guardar y visualizar el botón correctamente.'
                        }
                      }
                    })
                  }
                ]
              }
            }
          ]
        })
      };
    };

    try {
      const existingTicket = {
        summary: 'Soporte_Estudiante - Botón de guardar oculto en vista de notas',
        sections: {
          context: 'El botón de guardar se oculta visualmente en la vista de notas.',
          validationData: 'Alcance: General / Visual en interfaz.',
          expectedResult: 'El botón debe ser visible.'
        },
        attachments: []
      };

      const history = [
        { role: 'user', text: 'El botón de guardar se oculta en la vista de notas' },
        { role: 'ai', text: 'Ticket generado para el problema visual.' },
        { role: 'user', text: 'Este estudiante también lo reportó: INC 45281' }
      ];

      const result = await jiraService.processJiraEscalation(history, 'fake-api-key', {
        currentTicket: existingTicket,
        findUserFn: async (id) => {
          lookedUpIds.push(id);
          if (id === '45281') {
            return {
              profile: { full_name: 'Ana López' },
              incremental_user_code: 45281,
              _id: { $oid: '64fa8b29c1234567890abcde' },
              programs: [{ name: 'Bachillerato' }]
            };
          }
          return null;
        }
      });

      assert.deepEqual(lookedUpIds, ['45281']);
      assert.equal(result.status, 'COMPLETE');

      // Debe inyectar los datos reales de BD en el último turno del usuario (index 2)
      const latestTurnText = capturedPayload.contents[2].parts[0].text;
      assert.ok(latestTurnText.includes('Ana López'));
      assert.ok(latestTurnText.includes('64fa8b29c1234567890abcde'));

      // Y si aún NO existía ticket previo y el usuario pasa el ID en turno 2, también debe inyectarse en el último turno
      const preTicketResult = await jiraService.processJiraEscalation(
        [
          { role: 'user', text: 'Hola, tengo un caso visual en notas' },
          { role: 'ai', text: 'Cuéntame más detalles.' },
          { role: 'user', text: 'Se corta el botón para el estudiante INC 45281' }
        ],
        'fake-api-key',
        {
          findUserFn: async () => ({
            profile: { full_name: 'Ana López' },
            incremental_user_code: 45281,
            _id: { $oid: '64fa8b29c1234567890abcde' },
            programs: [{ name: 'Bachillerato' }]
          })
        }
      );

      assert.equal(preTicketResult.status, 'COMPLETE');
      const preTicketLatestTurn = capturedPayload.contents[2].parts[0].text;
      assert.ok(preTicketLatestTurn.includes('Ana López'));
      assert.equal(capturedPayload.contents[0].parts[0].text.includes('DATOS DE ESTUDIANTE'), false);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
