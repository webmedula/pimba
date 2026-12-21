// Pimba v1.9.0 — testes: anúncio volta só na página do último resultado de cada loteria (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { LOTERIAS } from '../assets/js/loterias.js';
import { SITE } from '../src/config.js';

execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'ignore' });
const ler = (rota) => readFileSync(`dist${rota}index.html`, 'utf8');
const temAdsense = (html) => html.includes('adsbygoogle');

test('versão 1.9.0', () => {
  assert.equal(SITE.versao, '1.9.0');
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).version, '1.9.0');
  assert.match(readFileSync('CHANGELOG.md', 'utf8'), /^## v1\.9\.0 — /m);
});

test('página do último resultado de cada loteria tem o script do AdSense e o texto próprio', () => {
  for (const l of LOTERIAS) {
    const html = ler(`/resultados/${l.slug}/`);
    assert.ok(temAdsense(html), `resultado ${l.slug}`);
    assert.match(html, /id="analise"/, `análise ${l.slug}`);
  }
});

test('home, estatísticas e bolões continuam sem anúncio', () => {
  assert.ok(!temAdsense(ler('/')));
  assert.ok(!temAdsense(ler('/boloes/')));
  for (const d of readdirSync('dist/estatisticas', { withFileTypes: true }).filter((e) => e.isDirectory())) {
    assert.ok(!temAdsense(ler(`/estatisticas/${d.name}/`)), `estatísticas ${d.name}`);
  }
});

test('concurso antigo continua noindex e sem anúncio no Worker', () => {
  const w = readFileSync('worker/index.js', 'utf8');
  assert.match(w, /if \(n\) \{\s*rw = semAnuncio\(rw\.on\('meta\[name="robots"\]'/);
});
