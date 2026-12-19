// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { isAnalysisActive } from '../src/fairplay.js';

function setup({ switchId = 'analysis', checked = true, mode = 'analysis', variant = 'chess', api = true, throwMode = false } = {}) {
  document.body.innerHTML = '';
  if (switchId) {
    const sw = document.createElement('input');
    sw.type = 'checkbox'; sw.id = switchId; sw.checked = checked;
    document.body.appendChild(sw);
  }
  const board = document.createElement('wc-chess-board');
  if (api) {
    board.game = {
      getMode: () => { if (throwMode) throw new Error('x'); return mode == null ? undefined : { name: mode }; },
      getVariant: () => variant
    };
  }
  document.body.appendChild(board);
  return board;
}

describe('fair play: todas las fuentes fallan cerradas', () => {

  it('permite análisis, revisión y observación', () => {
    expect(isAnalysisActive(setup({ mode: 'analysis' }))).toBe(true);
    expect(isAnalysisActive(setup({ mode: 'review' }))).toBe(true);
    expect(isAnalysisActive(setup({ mode: 'observing', switchId: 'evaluationSettings' }))).toBe(true);
  });
  it('conserva Analysis en Chat solo para la misma partida observada con barra visible', () => {
    const board = setup({ mode: 'observing', switchId: 'evaluationSettings' });
    expect(isAnalysisActive(board)).toBe(true);
    document.getElementById('evaluationSettings').remove();
    document.body.appendChild(document.createElement('wc-evaluation-bar'));
    expect(isAnalysisActive(board)).toBe(true);
    board.game = { ...board.game };
    expect(isAnalysisActive(board)).toBe(false);
  });
  it('bloquea un marcador de carga y una variante ilegible', () => {
    const board = setup();
    const placeholder = document.createElement('div');
    placeholder.game = board.game;
    expect(isAnalysisActive(placeholder)).toBe(false);
    board.game.getVariant = () => { throw new Error('loading'); };
    expect(isAnalysisActive(board)).toBe(false);
  });
  it('bloquea una partida propia', () => {
    expect(isAnalysisActive(setup({ mode: 'playing' }))).toBe(false);
  });
  it('bloquea modos desconocidos', () => {
    expect(isAnalysisActive(setup({ mode: 'puzzles' }))).toBe(false);
  });
  it('bloquea si no hay API del tablero o el modo no se puede leer', () => {
    expect(isAnalysisActive(setup({ api: false }))).toBe(false);
    expect(isAnalysisActive(setup({ mode: null }))).toBe(false);
    expect(isAnalysisActive(setup({ throwMode: true }))).toBe(false);
  });
  it('bloquea con el switch apagado o sin switch', () => {
    expect(isAnalysisActive(setup({ checked: false }))).toBe(false);
    expect(isAnalysisActive(setup({ switchId: null }))).toBe(false);
  });
  it('bloquea variantes', () => {
    expect(isAnalysisActive(setup({ variant: 'chess960' }))).toBe(false);
  });
  it('un interruptor cualquiera de la página no cuenta como Analysis', () => {
    const board = setup({ switchId: null });
    const other = document.createElement('input');
    other.type = 'checkbox'; other.className = 'cc-switch-checkbox-xyz'; other.checked = true;
    document.body.appendChild(other);
    expect(isAnalysisActive(board)).toBe(false);
  });
});
