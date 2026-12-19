import { CONFIG } from './config.js';
import { getBoardPieces, getLegalInfo, getPositionFen, learnedPieceLetters } from './board.js';
import { resolveLineMove, detectNotation, learnPieceLetters, parseScoreText, comparableScore } from './san.js';
import { fenTurnWhite } from './fen.js';
import { formatEngineScore } from './uci.js';

// Convierte una línea de chess.com en flecha: origen/destino y evaluación comparable (lado que mueve)
export function domArrows(boardEl, lines) {
  const pieces = getBoardPieces(boardEl);
  const legal = getLegalInfo(boardEl);
  if (!legal) {
    // Sin la lista de jugadas legales: el turno se toma del FEN reconstruido, no del texto de la línea
    const tw = fenTurnWhite(getPositionFen(boardEl));
    if (tw !== null) lines.forEach(l => { if (!l.hasMoveNumber) l.isWhite = tw; });
  }
  const turnWhite = legal ? legal.turnWhite : null;
  const lang = document.documentElement.lang || '';
  // Idioma de las letras, mirando todas las jugadas de todas las líneas (no solo la primera)
  const notation = detectNotation(lines.filter(l => !l.figurine).map(l => l.fullText), lang);
  // Qué significa cada letra en este idioma, aprendido de la lista de jugadas de la partida
  const learned = learnedPieceLetters(boardEl, learnPieceLetters);
  const arrows = [];
  lines.forEach(line => {
    const move = resolveLineMove(line, legal, pieces, lang, notation, learned);
    // chess.com a veces repite una jugada en dos líneas mientras las actualiza: se dibuja una sola vez
    if (!move || arrows.some(a => a.from === move.from && a.to === move.to)) return;
    const sc = parseScoreText(line.score);
    let cmp = null;
    if (sc && turnWhite !== null) cmp = comparableScore({ type: sc.type, value: turnWhite ? sc.value : -sc.value });
    arrows.push({ rank: line.rank, from: move.from, to: move.to, label: line.score, cmp });
  });
  return arrows;
}

function engineLineArrow(l, rank, whiteToMove) {
  return {
    rank, from: l.move.slice(0, 2), to: l.move.slice(2, 4),
    label: formatEngineScore(l, whiteToMove), cmp: comparableScore(l), pv: l.pv
  };
}

// Quita las flechas que pierden más de hideWorseBy frente a la mejor (sirve para las dos fuentes)
function applyHideWorse(arrows) {
  if (!(CONFIG.hideWorseBy > 0) || !arrows.length || arrows[0].cmp == null) return arrows;
  const best = arrows[0].cmp;
  return arrows.filter((a, i) => i === 0 || a.cmp == null || best - a.cmp <= CONFIG.hideWorseBy);
}

export function engineArrows(res) {
  const whiteToMove = res.turn !== 'b';
  const lines = res.lines.slice(0, CONFIG.multiPv);
  const arrows = applyHideWorse(lines.map(l => engineLineArrow(l, l.rank, whiteToMove)));
  if (CONFIG.showReply && lines.length && lines[0].reply) {
    arrows.push({ reply: true, rank: 0, from: lines[0].reply.slice(0, 2), to: lines[0].reply.slice(2, 4), label: '' });
  }
  return arrows;
}

// Completa las líneas de la página con jugadas distintas del motor, sin cambiar su orden.
export function completeArrows(pageArrows, res) {
  if (!res || !pageArrows.length) return applyHideWorse(pageArrows);
  const arrows = [...pageArrows];
  let reply = null;
  const used = new Set(arrows.map(a => a.from + a.to));
  const whiteToMove = res.turn !== 'b';
  let rank = arrows.reduce((m, a) => Math.max(m, a.rank), 0);
  for (let i = 0; i < res.lines.length && rank < CONFIG.multiPv; i++) {
    const l = res.lines[i];
    const key = l.move.slice(0, 4);
    if (used.has(key)) continue;
    used.add(key);
    arrows.push(engineLineArrow(l, ++rank, whiteToMove));
  }
  // Respuesta esperada: la del motor propio, solo si su mejor jugada coincide con la de chess.com
  const top = res.lines[0];
  if (CONFIG.showReply && top && top.reply && arrows[0] && top.move.slice(0, 4) === arrows[0].from + arrows[0].to) {
    reply = { reply: true, rank: 0, from: top.reply.slice(0, 2), to: top.reply.slice(2, 4), label: '' };
  }
  const out = applyHideWorse(arrows);
  if (reply) out.push(reply);
  return out;
}
