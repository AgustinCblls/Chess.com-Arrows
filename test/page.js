import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const bundle = readFileSync('chrome-extension/content.js', 'utf8');

// El script vive en su propia ventana, incluidos los temporizadores y observadores.
export function createPage(html = '') {
  const { window } = new JSDOM(html, {
    url: 'https://www.chess.com/analysis',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const tick = () => new Promise(resolve => window.requestAnimationFrame(resolve));
  async function load() {
    if (window.document.readyState === 'loading') {
      await new Promise(resolve => window.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    }
    window.eval(bundle);
    await tick();
    return window.__top3ArrowsHybrid;
  }
  return { window, document: window.document, tick, load };
}
