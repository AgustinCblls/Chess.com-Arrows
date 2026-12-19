import { expect, it } from 'vitest';
import { createPage } from './page.js';

it.each([false, true])('detiene el motor y limpia las flechas al entrar en playing (ownEngineOnly=%s)', async ownEngineOnly => {
  const { window, load } = createPage(
    '<input id="analysis" type="checkbox" checked><wc-chess-board></wc-chess-board>' +
    '<div class="engine-line-component"><span class="engine-line-node">1.e4</span></div>'
  );
  try {
    window.localStorage.setItem('top3arrows_settings', JSON.stringify({ ownEngineOnly }));
    const board = window.document.querySelector('wc-chess-board');
    let mode = 'analysis';
    board.game = {
      getMode: () => ({ name: mode }),
      getVariant: () => 'chess',
      getFEN: () => 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      getLegalMoves: () => [{ san: 'e4', from: 'e2', to: 'e4' }]
    };
    window.chesscom = { featuresConfig: { stockfish_release: {
      lite: { paths: { singleThreaded: { loader: '/stockfish.js' } } }
    } } };
    let worker;
    const commands = [];
    window.Worker = class {
      constructor() { worker = this; }
      postMessage(cmd) { commands.push(cmd); }
      send(data) { this.onmessage({ data }); }
    };

    const api = await load();
    expect(api.status().source).toBe('dom');
    worker.send('uciok\nreadyok');
    worker.send('info depth 10 multipv 1 score cp 35 pv d2d4\n' +
      'info depth 10 multipv 2 score cp 30 pv e2e4\ninfo depth 10 multipv 3 score cp 20 pv g1f3');
    await new Promise(resolve => window.setTimeout(resolve, 60));
    api.refresh();
    expect(api.status().source).toBe(ownEngineOnly ? 'engine' : 'dom+engine');
    const sig = board.querySelector('svg').getAttribute('data-sig');
    expect(sig).toContain(ownEngineOnly ? '1d2d4,2e2e4,3g1f3' : '1e2e4,2d2d4,3g1f3');

    mode = 'playing';
    api.refresh();
    expect(commands.at(-1)).toBe('stop');
    expect(board.querySelectorAll('polygon')).toHaveLength(0);
    worker.send('info depth 11 score cp 31 pv e2e4\nbestmove e2e4');
    api.refresh();
    expect(api.status()).toMatchObject({ source: 'off', engine: { searching: false, wantedFen: null, lines: [] } });
    expect(board.querySelectorAll('polygon')).toHaveLength(0);
    expect(commands.filter(c => c.startsWith('go '))).toHaveLength(1);
  } finally {
    window.close();
  }
});
