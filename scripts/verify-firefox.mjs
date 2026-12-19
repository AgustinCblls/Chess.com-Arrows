// Verifica los ZIP que se distribuyen, no la copia sin comprimir de dist/firefox.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { root, version } from './build.mjs';

function archive(name) {
  return unzipSync(readFileSync(new URL(`dist/chesscom-arrows-${name}-${version}.zip`, root)));
}

const addon = archive('firefox');
const source = archive('source');
const manifest = JSON.parse(strFromU8(addon['manifest.json']));
assert.equal(manifest.version, version);
assert.doesNotMatch(strFromU8(addon['content.js']), /unpkg\.com|cdnjs\.cloudflare\.com|stockfish_release|assets-chess-engine/i);
for (const path of manifest.content_scripts.flatMap(script => script.js)) {
  assert.ok(addon[path]?.length, 'Missing content script: ' + path);
}
for (const path of manifest.web_accessible_resources.flatMap(group => group.resources)) {
  assert.deepEqual(addon[path], source['vendor/stockfish/' + path.split('/').pop()], path);
  assert.ok(addon[path]?.length, 'Missing engine file: ' + path);
}
for (const path of ['BUILD.md', 'LICENSE', 'package.json', 'package-lock.json', 'scripts/build.mjs',
  'scripts/package-firefox.mjs', 'scripts/verify-firefox.mjs', 'chrome-extension/manifest.json',
  'src/main.js', 'test/smoke.test.js', 'test/smoke-es.test.js']) {
  assert.ok(source[path]?.length, 'Missing source file: ' + path);
}
console.log('Firefox archives verified for v' + version);
