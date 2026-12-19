// ─────────────────────────── Salida UCI del motor (funciones puras) ───────────────────────────

// Una línea "info ..." → { rank, move, reply, pv, type, value, depth } o null si no sirve
export function parseInfoLine(line, maxRank) {
  const pvm = / pv ((?:[a-h][1-8][a-h][1-8][qrbn]?\s*)+)/.exec(line);
  if (!pvm) return null;
  if (line.indexOf(' lowerbound') !== -1 || line.indexOf(' upperbound') !== -1) return null; // valores provisionales
  const sc = / score (cp|mate) (-?\d+)/.exec(line);
  if (!sc) return null;
  const d = / depth (\d+)/.exec(line);
  const mp = / multipv (\d+)/.exec(line);
  const rank = mp ? parseInt(mp[1], 10) : 1;
  if (rank < 1 || rank > maxRank) return null;
  const pv = pvm[1].trim().split(/\s+/);
  return {
    rank,
    move: pv[0],
    reply: pv[1] || null,
    pv,
    type: sc[1],
    value: parseInt(sc[2], 10),
    depth: d ? parseInt(d[1], 10) : 0
  };
}

// Junta las líneas que va mandando el motor por profundidad y devuelve las de la profundidad
// completa más alta. Si la búsqueda se corta a mitad de una pasada, mezclar profundidades deja
// las flechas en un orden que no cuadra con sus números.
export function createLineCollector() {
  const pending = new Map();
  let best = null;
  return {
    reset() { pending.clear(); best = null; },
    size() { return pending.size; },
    add(info) {
      let atDepth = pending.get(info.depth);
      if (!atDepth) { atDepth = new Map(); pending.set(info.depth, atDepth); }
      atDepth.set(info.rank, info);
    },
    // Devuelve las líneas elegidas (ordenadas por puesto, sin jugadas repetidas) o null
    commit() {
      // Al recibir stop, Stockfish puede repetir una jugada en dos puestos de la misma
      // profundidad. Comparar las jugadas distintas antes de descartar la pasada anterior.
      for (const [depth, byRank] of pending) {
        const seen = new Set();
        const lines = Array.from(byRank.values())
          .sort((a, b) => a.rank - b.rank)
          .filter(l => !seen.has(l.move) && seen.add(l.move));
        if (!best || lines.length > best.length ||
            (lines.length === best.length && depth >= best[0].depth)) best = lines;
      }
      if (best) {
        for (const depth of pending.keys()) if (depth < best[0].depth) pending.delete(depth);
      }
      return best;
    }
  };
}

// Evaluación (desde el lado que mueve, como la da UCI) → texto desde el lado blanco, como chess.com
export function formatEngineScore(line, whiteToMove) {
  const v = whiteToMove ? line.value : -line.value;
  if (line.type === 'mate') return (v < 0 ? '-M' : '+M') + Math.abs(v);
  const pawns = v / 100;
  return (pawns > 0 ? '+' : '') + pawns.toFixed(2);
}
