// @vitest-environment jsdom
// Adaptador de la interfaz Worker al ejecutable UCI del mismo Stockfish que se incluye en Firefox.
import { expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createEngine } from '../src/engine.js';
import { BUNDLED_ENGINE } from '../src/config.js';

it('Stockfish incluido termina una vez en mate y en ahogado y acepta la posición siguiente', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arrows-stockfish-'));
  const searches = [];
  let child;
  try {
    // El cargador usa CommonJS en Node y busca el WASM junto al archivo de entrada.
    const loader = BUNDLED_ENGINE.js.replace(/\.js$/, '.cjs');
    copyFileSync(join('vendor/stockfish', BUNDLED_ENGINE.js), join(dir, loader));
    copyFileSync(join('vendor/stockfish', BUNDLED_ENGINE.wasm), join(dir, BUNDLED_ENGINE.wasm));
    child = spawn(process.execPath, [loader], { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    vi.stubGlobal('Worker', class {
      constructor() {
        createInterface({ input: child.stdout }).on('line', data => this.onmessage?.({ data }));
      }
      postMessage(cmd) {
        if (cmd.startsWith('go ') && searches.push(cmd) > 3) return; // acotar incluso si reaparece el bucle
        child.stdin.write(cmd + '\n');
      }
      terminate() { child.kill(); }
    });
    const engine = createEngine({ chesscom: { featuresConfig: {
      stockfish_release: { lite: { paths: { singleThreaded: { loader } } } }
    } } });
    engine.setTargetDepth(5, true);
    for (const fen of ['7k/6Q1/6K1/8/8/8/8/8 b - - 0 1', '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1']) {
      engine.request(fen);
      await vi.waitFor(() => expect(engine.status().done).toBe(true), { timeout: 4000 });
      expect(engine.getResult(fen)).toBeNull();
      engine.request(fen);
    }
    expect(searches).toHaveLength(2);
    const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    engine.request(start);
    await vi.waitFor(() => expect(engine.getResult(start)?.done).toBe(true), { timeout: 4000 });
    expect(engine.getResult(start).lines).toHaveLength(3);
    expect(searches).toHaveLength(3);
  } finally {
    vi.unstubAllGlobals();
    if (child && child.exitCode === null && !child.signalCode) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
