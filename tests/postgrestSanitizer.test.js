import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePostgrestTerm } from '../src/services/usuariosService.js';

describe('sanitizePostgrestTerm', () => {
  test('elimina delimitadores y comodines peligrosos de PostgREST preservando correos y nombres', () => {
    assert.equal(sanitizePostgrestTerm('juan.perez+1@kuepa.com'), 'juan.perez+1@kuepa.com');
    assert.equal(sanitizePostgrestTerm('test,id.eq.1,(admin)*'), 'test id.eq.1 admin');
    assert.equal(sanitizePostgrestTerm('a\\b%c_d'), 'a b c d');
  });

  test('maneja valores nulos, indefinidos o vacíos de forma segura', () => {
    assert.equal(sanitizePostgrestTerm(null), '');
    assert.equal(sanitizePostgrestTerm(undefined), '');
    assert.equal(sanitizePostgrestTerm('   '), '');
  });
});
