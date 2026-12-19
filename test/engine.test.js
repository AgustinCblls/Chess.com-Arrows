// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngine } from '../src/engine.js';
import { CONFIG, BUNDLED_ENGINE } from '../src/config.js';

const mate = '7k/6Q1/6K1/8/8/8/8/8 b - - 0 1';
const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const page = { chesscom: { featuresConfig: { stockfish_release: {
  lite: { paths: { singleThreaded: { loader: '/stockfish.js' } } }
} } } };

let engine, worker;
class FakeWorker {
  commands = [];
  constructor() { worker = this; }
  postMessage(cmd) { this.commands.push(cmd); }
  terminate() { this.terminated = true; }
  send(data) { this.onmessage({ data }); }
  searches() { return this.commands.filter(c => c.startsWith('go ')); }
}

async function boot(fen) {
  engine.request(fen);
  await vi.advanceTimersByTimeAsync(0);
  expect(worker.commands).toEqual(['uci']);
  worker.send('option name Hash type spin default 1 min 1 max 8\nuciok');
  expect(worker.commands).toContain('setoption name Hash value 8');
  expect(worker.commands.at(-1)).toBe('isready');
  worker.send('readyok');
  expect(worker.commands.at(-2)).toBe('position fen ' + fen);
}

describe('ciclo del motor UCI', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    engine = createEngine(page);
  });
  afterEach(() => {
    document.documentElement.removeAttribute(BUNDLED_ENGINE.baseAttr);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('cambia al motor incluido, vuelve a analizar y libera las URL al apagar', async () => {
    await boot(start);
    worker.send('info depth 18 score cp 30 pv e2e4\nbestmove e2e4');
    const base = 'moz-extension://test/engine/';
    document.documentElement.setAttribute(BUNDLED_ENGINE.baseAttr, base);
    const fetchFile = vi.fn(async () => ({ ok: true, blob: async () => new Blob() }));
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('fetch', fetchFile);
    vi.stubGlobal('URL', { createObjectURL: blob => 'blob:' + blob.type, revokeObjectURL });
    const previous = worker;
    engine.forceReserveOnly();
    await vi.advanceTimersByTimeAsync(0);
    expect(previous.terminated).toBe(true);
    for (const ext of ['js', 'wasm']) {
      expect(fetchFile).toHaveBeenCalledWith(base + BUNDLED_ENGINE[ext], expect.objectContaining({
        integrity: BUNDLED_ENGINE[ext + 'Integrity'], credentials: 'omit'
      }));
    }
    worker.send('uciok\nreadyok');
    expect(worker.searches()).toHaveLength(1);
    expect(engine.getResult(start)).toBeNull();
    engine.release();
    worker.send('bestmove e2e4');
    vi.advanceTimersByTime(CONFIG.engineIdleKillMs);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:application/javascript');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:application/wasm');
  });

  it.each(['(none)', '0000'])('no reintenta una posición sin jugadas (%s)', async move => {
    await boot(mate);
    worker.send('info depth 0 score mate 0\nbestmove ' + move);
    engine.setTargetDepth(28, true);
    engine.request(mate);
    expect(worker.searches()).toHaveLength(1);
    expect(engine.status()).toMatchObject({ searching: false, done: true, lines: [] });
    expect(engine.getResult(mate)).toBeNull();
    engine.request(start);
    expect(worker.searches()).toHaveLength(2);
    expect(engine.status().searchFen).toBe(start);
  });

  it('ignora la respuesta tardía de la posición descartada y arranca la última', async () => {
    await boot(mate);
    engine.request(start);
    expect(worker.commands.at(-1)).toBe('stop');
    worker.send('bestmove (none)');
    expect(worker.searches()).toHaveLength(2);
    expect(engine.status()).toMatchObject({ searching: true, searchFen: start, discard: false });
    worker.send('info depth 18 score cp 30 pv e2e4 e7e5\nbestmove e2e4');
    expect(engine.getResult(start)).toMatchObject({ done: true, depth: 18 });
    engine.setTargetDepth(22, true);
    expect(worker.searches()).toHaveLength(3);
    expect(engine.getResult(start).lines[0].move).toBe('e2e4');
  });

  it('descarta resultados pendientes al apagar y termina el worker inactivo', async () => {
    await boot(start);
    worker.send('info depth 10 score cp 30 pv e2e4');
    engine.release();
    worker.send('info depth 11 score cp 35 pv d2d4\nbestmove d2d4');
    vi.advanceTimersByTime(CONFIG.engineIdleKillMs);
    expect(worker.terminated).toBe(true);
    expect(engine.status()).toMatchObject({ state: 'off', wantedFen: null, lines: [] });
    expect(worker.searches()).toHaveLength(1);
  });

  it('cuenta solo el tiempo de búsqueda al retomar una posición', async () => {
    await boot(start);
    worker.send('info depth 18 score cp 30 pv e2e4');
    vi.advanceTimersByTime(1000);
    expect(worker.commands.at(-1)).toBe('stop');
    worker.send('bestmove e2e4');
    vi.advanceTimersByTime(5000);
    engine.setTargetDepth(25, true);
    expect(worker.commands.at(-1)).toBe('go depth 40 movetime 59000');
    worker.send('info depth 20 score cp 28 pv e2e4');
    vi.advanceTimersByTime(59000);
    worker.send('bestmove e2e4');
    engine.request(start);
    expect(worker.searches()).toHaveLength(2);
  });

  it('no reanuda si el motor termina sin variante', async () => {
    await boot(start);
    worker.send('bestmove e2e4');
    engine.request(start);
    expect(worker.searches()).toHaveLength(1);
  });

  it('reinicia si stop no recibe respuesta e ignora al worker anterior', async () => {
    await boot(start);
    const old = worker;
    engine.request(mate);
    await vi.advanceTimersByTimeAsync(CONFIG.engineStopTimeoutMs);
    expect(old.terminated).toBe(true);
    worker.send('uciok\nreadyok');
    old.send('info depth 18 score cp 30 pv e2e4\nbestmove e2e4');
    expect(engine.status()).toMatchObject({ searchFen: mate, boots: 2, searching: true, lines: [] });
  });
});
