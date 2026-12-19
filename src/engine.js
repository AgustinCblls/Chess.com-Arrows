// ─────────────────────────── Motor propio (Stockfish en un Web Worker) ───────────────────────────
import { CONFIG } from './config.js';
import { findEngineCandidates } from './engine-sources.js';
import { log, info, warn, diag, markOnce } from './log.js';
import { parseInfoLine, createLineCollector } from './uci.js';
import { followAction, FOLLOW_MAX_DEPTH, FOLLOW_MAX_MS } from './follow.js';

export function createEngine(PAGE) {
  let worker = null;
  let state = 'off';        // off | booting | ready
  let label = '';
  let bootSeq = 0;
  let bootTimer = null, idleTimer = null, stopTimer = null, commitTimer = null, silenceTimer = null;
  let silentKills = 0;
  let candidates = null, candIdx = 0, deadUntil = 0, crashes = 0;
  let bootAttempt = 0, bootCount = 0;
  let optsDirty = false, hashMax = Infinity;
  let disposeWorker = null;

  let searching = false;    // hay un "go" en curso (se espera su "bestmove")
  let discard = false;      // la búsqueda en curso ya no interesa (se envió "stop")
  let searchFen = null;
  let wantedFen = null;
  const collector = createLineCollector();
  let result = null;        // { fen, turn, depth, lines, done, capped, remainingMs }
  let onUpdate = function () {};
  // Seguir la profundidad de chess.com (CONFIG.followChessComDepth)
  let targetDepth = null, targetStable = true; // lo que muestra chess.com y si dejó de subir
  let stopSent = false, searchStartedAt = 0;

  function post(cmd) {
    try { if (worker) worker.postMessage(cmd); } catch (e) { warn('no se pudo enviar "' + cmd + '" al motor:', e); }
  }

  function killWorker() {
    bootSeq++;
    clearTimeout(bootTimer); clearTimeout(stopTimer); clearTimeout(commitTimer); clearTimeout(silenceTimer);
    bootTimer = stopTimer = commitTimer = silenceTimer = null;
    if (worker) { try { worker.terminate(); } catch (e) { /* ya terminado */ } }
    worker = null;
    disposeWorker?.();
    disposeWorker = null;
    searching = false; discard = false; searchFen = null;
    state = 'off';
  }

  function boot() {
    if (state !== 'off' || Date.now() < deadUntil) return;
    if (!candidates) candidates = findEngineCandidates(PAGE);
    if (candIdx >= candidates.length) {
      candIdx = 0; bootAttempt = 0;
      deadUntil = Date.now() + 30000;
      warn('ningún motor propio respondió; se reintenta en 30 s');
      return;
    }
    const cand = candidates[candIdx];
    const seq = ++bootSeq;
    const timeouts = CONFIG.engineBootTimeoutsMs;
    const limit = timeouts[Math.min(bootAttempt, timeouts.length - 1)];
    state = 'booting';
    hashMax = Infinity;
    label = cand.label;
    bootCount++;
    markOnce('engineBoot');
    log('arrancando motor (intento ' + (bootAttempt + 1) + '):', label);
    bootTimer = setTimeout(() => { if (seq === bootSeq) bootTimedOut(limit); }, limit);
    Promise.resolve()
      .then(() => cand.create())
      .then(({ worker: w, dispose }) => {
        if (seq !== bootSeq) { w.terminate(); dispose?.(); return; }
        worker = w;
        disposeWorker = dispose;
        w.onmessage = ev => { if (seq === bootSeq) onMessage(ev.data); };
        w.onerror = ev => {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (seq === bootSeq) onWorkerError(ev && ev.message);
        };
        post('uci');
      })
      .catch(err => { if (seq === bootSeq) failCandidate((err && err.message) || String(err)); });
  }

  // El worker no respondió a tiempo. A veces se queda colgado si arranca mientras la página carga,
  // así que primero se reintenta el mismo motor con más margen y solo después se pasa al siguiente.
  function bootTimedOut(limit) {
    bootAttempt++;
    if (bootAttempt < CONFIG.engineBootTimeoutsMs.length) {
      log('el motor no respondió en ' + limit + ' ms; se reintenta');
      killWorker();
      boot();
    } else {
      failCandidate('sin respuesta');
    }
  }

  function failCandidate(reason) {
    warn('el motor "' + label + '" no arrancó (' + reason + '); se prueba el siguiente');
    diag('engineFailed', { label, reason });
    killWorker();
    candIdx++; bootAttempt = 0;
    boot();
  }

  function onWorkerError(message) {
    if (state === 'booting') { failCandidate(message || 'error'); return; }
    warn('el motor falló:', message || 'error');
    crashes++;
    killWorker();
    result = null;
    if (crashes >= 2) { crashes = 0; candIdx++; bootAttempt = 0; }
    if (wantedFen) boot();
  }

  function onMessage(data) {
    const text = typeof data === 'string' ? data : (data && typeof data.data === 'string' ? data.data : '');
    if (!text) return;
    if (text.indexOf('\n') === -1) { handleLine(text.trim()); return; }
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) handleLine(parts[i].trim());
  }

  function handleLine(line) {
    if (!line) return;
    if (state === 'booting') {
      const hm = /^option name Hash .*\bmax (\d+)/.exec(line);
      if (hm) hashMax = parseInt(hm[1], 10);
      if (line === 'uciok') {
        applyOptions();
        post('isready');
      } else if (line === 'readyok') {
        clearTimeout(bootTimer); bootTimer = null;
        state = 'ready';
        bootAttempt = 0;
        markOnce('engineReady');
        info('motor propio listo:', label);
        pump();
      }
      return;
    }
    if (state !== 'ready') return;
    if (line.lastIndexOf('info ', 0) === 0) {
      if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; silentKills = 0; }
      if (searching && !discard) {
        const parsed = parseInfoLine(line, CONFIG.multiPv);
        if (parsed) {
          collector.add(parsed);
          if (!commitTimer) commitTimer = setTimeout(() => { commitTimer = null; if (flushCommit()) onUpdate(); }, 40);
        }
      }
      return;
    }
    if (line.lastIndexOf('bestmove', 0) === 0) {
      clearTimeout(stopTimer); stopTimer = null;
      clearTimeout(silenceTimer); silenceTimer = null;
      const stale = discard;
      searching = false; discard = false;
      if (!stale && result && result.fen === searchFen) {
        flushCommit();
        result.done = true;
        // Mate o ahogado: sin jugada legal nunca habrá una profundidad mayor.
        // Tampoco reiterar si el motor terminó sin enviar una variante utilizable.
        if (/^bestmove\s+(?:\(none\)|0000)(?:\s|$)/.test(line)) result.lines = [];
        result.remainingMs -= Date.now() - searchStartedAt;
        result.capped = !result.lines.length || result.remainingMs <= 300;
        crashes = 0;
        onUpdate();
      }
      pump();
    }
  }

  // Pasa a "result" las líneas recibidas (el motor las envía en ráfagas de multiPv líneas)
  function flushCommit() {
    clearTimeout(commitTimer); commitTimer = null;
    if (!result || discard) return false;
    const lines = collector.commit();
    if (!lines) return false;
    if (result.lines.length && lines[0].depth < result.depth) return false; // búsqueda retomada: aún por debajo
    result.lines = lines;
    result.depth = lines[0].depth;
    checkFollow();
    return true;
  }

  function followState() {
    return {
      target: targetDepth, stable: targetStable, ourDepth: result ? result.depth : 0,
      searching: searching && !discard, stopSent, done: !!(result && result.done),
      capped: !!result?.capped, maxDepth: CONFIG.maxDepth
    };
  }

  // Con "seguir a chess.com": para la búsqueda al alcanzar su profundidad (sin descartarla)
  function checkFollow() {
    if (!CONFIG.followChessComDepth || state !== 'ready' || !result || result.fen !== searchFen) return;
    if (followAction(followState()) === 'stop') { stopSent = true; post('stop'); }
  }

  // Profundidad que muestra chess.com en este momento (null si no se ve) y si dejó de subir
  function setTargetDepth(depth, stable) {
    targetDepth = depth; targetStable = stable;
    if (!CONFIG.followChessComDepth) return;
    checkFollow();
    pump();
  }

  // Envía al motor los ajustes actuales (solo se llama cuando no hay una búsqueda en curso)
  function applyOptions() {
    optsDirty = false;
    post('setoption name MultiPV value ' + CONFIG.multiPv);
    post('setoption name Hash value ' + Math.max(1, Math.min(CONFIG.hashMb, hashMax)));
  }

  // El usuario cambió un ajuste: se descarta el análisis actual y se repite con los valores nuevos
  function reconfigure() {
    optsDirty = true;
    result = null;
    clearTimeout(commitTimer); commitTimer = null;
    if (state !== 'ready') return;
    if (searching) { interrupt(); return; } // al llegar "bestmove", pump() vuelve a empezar
    pump();
  }

  // keep: retomar la misma posición (seguir a chess.com) conservando las flechas que ya hay
  function start(fen, keep) {
    if (optsDirty) applyOptions();
    searching = true; discard = false; searchFen = fen; stopSent = false;
    collector.reset();
    if (keep && result && result.fen === fen) result.done = false;
    else result = { fen, turn: fen.split(' ')[1] === 'b' ? 'b' : 'w', depth: 0, lines: [], done: false, capped: false, remainingMs: FOLLOW_MAX_MS };
    log(keep ? 'retomando' : 'analizando', fen);
    post('position fen ' + fen);
    searchStartedAt = Date.now();
    post(CONFIG.followChessComDepth
      ? 'go depth ' + FOLLOW_MAX_DEPTH + ' movetime ' + result.remainingMs
      : 'go depth ' + CONFIG.maxDepth + ' movetime ' + CONFIG.maxTimeMs);
    // Vigilancia: a veces el worker se queda sin responder (visto al empezar una revancha). Si no dice
    // nada enseguida se reinicia; tras tres seguidas se trata como un fallo del motor.
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => {
      silenceTimer = null;
      if (!searching || discard || searchFen !== fen) return;
      silentKills++;
      diag('engineSilent', { n: silentKills });
      if (silentKills >= 3) { silentKills = 0; onWorkerError('sin respuesta'); return; }
      warn('el motor no responde; se reinicia');
      killWorker();
      result = null;
      if (wantedFen) boot();
    }, CONFIG.engineSilenceMs);
  }

  function pump() {
    if (state !== 'ready' || searching || !wantedFen) return;
    if (result && result.fen === wantedFen) {
      // ya analizada; con "seguir a chess.com" se retoma si chess.com llegó más hondo
      if (CONFIG.followChessComDepth && followAction(followState()) === 'extend') start(wantedFen, true);
      return;
    }
    start(wantedFen);
  }

  function interrupt() {
    if (!searching || discard) return;
    discard = true;
    result = null;
    clearTimeout(commitTimer); commitTimer = null;
    post('stop');
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => {
      stopTimer = null;
      if (searching && discard) {
        diag('engineStopTimeout', {});
        warn('el motor no respondió a "stop"; se reinicia');
        killWorker();
        if (wantedFen) boot();
      }
    }, CONFIG.engineStopTimeoutMs);
  }

  function request(fen) {
    clearTimeout(idleTimer); idleTimer = null;
    wantedFen = fen;
    if (state === 'off') { boot(); return; }
    if (state !== 'ready') return; // arrancando: pump() al estar listo
    if (searching) {
      if (!discard && searchFen !== fen) interrupt();
      return;
    }
    pump();
  }

  function armIdleTimer() {
    if (state !== 'off' && !idleTimer) {
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (wantedFen === null && state !== 'off') { log('motor apagado por inactividad'); killWorker(); result = null; }
      }, CONFIG.engineIdleKillMs);
    }
  }

  // Arranca el worker sin analizar nada, para que esté listo cuando haga falta
  function prewarm() {
    if (state === 'off') boot();
    if (wantedFen === null) armIdleTimer();
  }

  function release() {
    if (wantedFen !== null) {
      wantedFen = null;
      if (state === 'ready' && searching) interrupt();
    }
    armIdleTimer();
  }

  function getResult(fen) {
    return result && result.fen === fen && result.lines.length ? result : null;
  }

  function status() {
    return {
      state, label, boots: bootCount, searching, discard, searchFen, wantedFen,
      depth: result ? result.depth : null, targetDepth, targetStable,
      done: result ? result.done : null,
      lines: result ? result.lines.map(l => l.rank + ':' + l.move + ' ' + l.type + ' ' + l.value + ' d' + l.depth) : []
    };
  }

  // Solo para pruebas: fuerza los motores de reserva (incluido y CDN) saltándose el de chess.com
  function forceReserveOnly() {
    killWorker();
    result = null;
    candidates = findEngineCandidates(PAGE, true);
    candIdx = 0; bootAttempt = 0; deadUntil = 0;
    if (wantedFen) boot();
  }

  return { request, release, prewarm, reconfigure, getResult, status, forceReserveOnly, setTargetDepth, setOnUpdate: fn => { onUpdate = fn; } };
}
