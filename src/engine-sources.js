import { CDN_ENGINES, BUNDLED_ENGINE } from './config.js';

function fetchVerified(url, integrity) {
  return fetch(url, { integrity, credentials: 'omit', mode: 'cors' })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return r.blob(); });
}

// Cada intento administra sus propias URL, incluso si termina después de un reinicio.
function blobWorker(js, wasm) {
  const urls = [];
  function blobUrl(blob, type) {
    const url = URL.createObjectURL(new Blob([blob], { type }));
    urls.push(url);
    return url;
  }
  const dispose = () => urls.forEach(url => URL.revokeObjectURL(url));
  try {
    const jsUrl = blobUrl(js, 'application/javascript');
    const url = wasm ? jsUrl + '#' + encodeURIComponent(blobUrl(wasm, 'application/wasm')) + ',worker' : jsUrl;
    const worker = new Worker(url);
    return { worker, dispose };
  } catch (err) {
    dispose();
    throw err;
  }
}

// Motor descargado de una CDN: el JS (y el WASM si lo hay) se verifican con SRI antes de usarse.
// El cargador de Stockfish lee la ruta del .wasm de lo que va tras "#" en la URL del worker.
function cdnCandidate(c) {
  return {
    label: c.label,
    create: () => Promise.all([
      fetchVerified(c.js, c.jsIntegrity),
      c.wasm ? fetchVerified(c.wasm, c.wasmIntegrity) : Promise.resolve(null)
    ]).then(([js, wasm]) => blobWorker(js, wasm))
  };
}

function pageCandidates(PAGE) {
  const urls = [];
  const push = u => { if (typeof u === 'string' && u && urls.indexOf(u) === -1) urls.push(u); };
  const isolated = !!PAGE.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined';

  // chess.com publica en su configuración las rutas del Stockfish que usa para la barra de evaluación
  try {
    const fc = PAGE.chesscom && PAGE.chesscom.featuresConfig;
    if (fc && typeof fc === 'object') {
      const releases = Object.keys(fc)
        .filter(k => /^stockfish_release/i.test(k))
        .map(k => fc[k])
        .filter(r => r && typeof r === 'object')
        .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0));
      for (const r of releases) {
        const p = r.lite && r.lite.paths;
        if (!p) continue;
        push(p.singleThreaded && p.singleThreaded.loader);
        if (isolated) push(p.multiThreaded && p.multiThreaded.loader);
      }
      for (const r of releases) {
        const p = r.lite && r.lite.paths;
        if (p) push(p.asm);
      }
    }
  } catch (e) { /* se intenta la búsqueda genérica */ }

  // Si cambian los nombres de la configuración: buscar cualquier ruta del motor dentro de window.chesscom
  if (!urls.length) {
    try {
      const found = [];
      const seen = new Set();
      let budget = 20000;
      (function walk(o, depth) {
        if (!o || typeof o !== 'object' || depth > 6 || seen.has(o) || budget <= 0) return;
        seen.add(o);
        let keys;
        try { keys = Object.keys(o); } catch (e) { return; }
        for (const k of keys) {
          if (--budget <= 0) return;
          let v;
          try { v = o[k]; } catch (e) { continue; }
          if (typeof v === 'string') {
            if (/assets-chess-engine\/Stockfish\/stockfish[\w.-]*\.js$/i.test(v)) found.push(v);
          } else if (v && typeof v === 'object') walk(v, depth + 1);
        }
      })(PAGE.chesscom, 0);
      found.filter(u => /lite-single/i.test(u)).forEach(push);
      if (isolated) found.filter(u => /lite/i.test(u) && !/single|asm/i.test(u)).forEach(push);
      found.filter(u => /asm/i.test(u)).forEach(push);
    } catch (e) { /* quedan las CDN */ }
  }

  return urls.map(u => ({ label: u, create: () => ({ worker: new Worker(u) }) }));
}

export function findEngineCandidates(page, reserveOnly) {
  const reserve = reserveCandidates();
  // Firefox AMO solo usa el motor incluido. esbuild elimina la búsqueda en la página.
  return __STORE_BUILD__ || reserveOnly ? reserve : pageCandidates(page).concat(reserve);
}

// Motores de reserva: el incluido en la extensión (si la hay) y luego los de CDN (userscript y Chrome)
function reserveCandidates() {
  const list = [];
  const base = document.documentElement.getAttribute(BUNDLED_ENGINE.baseAttr);
  if (base && /^(moz|chrome|safari-web)-extension:\/\/[^/]+\/.*\/$/.test(base)) {
    list.push(cdnCandidate({
      label: BUNDLED_ENGINE.label,
      js: base + BUNDLED_ENGINE.js, jsIntegrity: BUNDLED_ENGINE.jsIntegrity,
      wasm: base + BUNDLED_ENGINE.wasm, wasmIntegrity: BUNDLED_ENGINE.wasmIntegrity
    }));
  }
  CDN_ENGINES.forEach(c => list.push(cdnCandidate(c)));
  return list;
}
