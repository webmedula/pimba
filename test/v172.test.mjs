// Pimba v1.7.2 — testes: anúncio só no conteúdo próprio (artigos do blog e Chances) (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { LOTERIAS } from '../assets/js/loterias.js';
import { ARTIGOS } from '../conteudo/blog/index.mjs';
import { SITE } from '../src/config.js';

execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'ignore' });
const ler = (rota) => readFileSync(`dist${rota}index.html`, 'utf8');
const temAdsense = (html) => html.includes('adsbygoogle');

test('versão 1.7.2', () => {
  assert.equal(SITE.versao, '1.7.2');
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).version, '1.7.2');
  assert.match(readFileSync('CHANGELOG.md', 'utf8'), /^## v1\.7\.2 — /m);
});

test('home, resultado e estatísticas de cada loteria sem anúncio (dados da CAIXA)', () => {
  assert.ok(!temAdsense(ler('/')));
  for (const l of LOTERIAS) assert.ok(!temAdsense(ler(`/resultados/${l.slug}/`)), `resultado ${l.slug}`);
  for (const d of readdirSync('dist/estatisticas', { withFileTypes: true }).filter((e) => e.isDirectory())) {
    assert.ok(!temAdsense(ler(`/estatisticas/${d.name}/`)), `estatísticas ${d.name}`);
  }
});

test('artigos do blog e Chances continuam com o script do AdSense', () => {
  assert.ok(temAdsense(ler('/probabilidades/')));
  for (const a of ARTIGOS) assert.ok(temAdsense(ler(`/blog/${a.slug}/`)), `artigo ${a.slug}`);
});

test('página sem anúncio perde também os espaços de anúncio, mesmo com ID de bloco', () => {
  const build = readFileSync('scripts/build.mjs', 'utf8');
  assert.match(build, /\$\{anuncios \? corpo : semEspacoAnuncio\(corpo\)\}/);
  const tira = new Function(`${build.match(/const semEspacoAnuncio = [^\n]+/)[0]}; return semEspacoAnuncio;`)();
  assert.equal(tira('a<aside class="ad-slot" data-pos="x"><ins class="adsbygoogle"></ins><script>1</script></aside>b'), 'ab');
});

test('Sobre e Privacidade dizem onde o anúncio aparece', () => {
  for (const r of ['/sobre/', '/privacidade/']) assert.match(ler(r), /só nos artigos do blog e na página de chances/);
});
