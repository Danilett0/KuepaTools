import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { shouldHandleFormEscape } from '../src/utils/keyboard.js';

describe('shouldHandleFormEscape', () => {
  test('retorna false si la tecla no es Escape o el evento ya fue prevenido', () => {
    assert.equal(shouldHandleFormEscape({ key: 'Enter', defaultPrevented: false }, false), false);
    assert.equal(shouldHandleFormEscape({ key: 'Escape', defaultPrevented: true }, false), false);
    assert.equal(shouldHandleFormEscape(null, false), false);
  });

  test('retorna false si la Paleta de IA está abierta aunque se presione Escape', () => {
    assert.equal(shouldHandleFormEscape({ key: 'Escape', defaultPrevented: false }, true), false);
  });

  test('retorna true únicamente en Escape no prevenido con la Paleta de IA cerrada', () => {
    assert.equal(shouldHandleFormEscape({ key: 'Escape', defaultPrevented: false }, false), true);
  });
});
