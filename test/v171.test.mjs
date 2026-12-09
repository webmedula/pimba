// Pimba v1.7.1 — testes: site não abre com versão antiga no celular (HTML sem cache, service worker) (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture } from './mock-caixa.mjs';
import { serviceWorker } from '../scripts/app.mjs';

const guardado = new Map();
globalThis.caches = {
  default: {
    match: async (req) => (guardado.has(req.url) ? new Response(guardado.get(req.url)) : undefined),
    put: async (req, resp) => { guardado.set(req.url, await resp.text()); },
  },
};
const ULTIMO = { megasena: 2950, lotofacil: 3540, quina: 6890, lotomania: 2820, timemania: 2300, duplasena: 2850, diadesorte: 1130, supersete: 760, maismilionaria: 300, federal: 6010, loteca: 1210 };
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  const api = u.pathname.split('/api/')[1].split('/')[0];
  return new Response(JSON.stringify(fixture(api, ULTIMO[api])));
};
// HTMLRewriter só existe no Cloudflare: aqui só importa o cabeçalho, então devolve a página como veio
globalThis.HTMLRewriter ??= class { on() { return this; } transform(r) { return r; } };
const { default: worker } = await import('../worker/index.js');
const html = '<html><head><title>x</title><meta name="robots" content="index,follow"><link rel="canonical" href=""></head><body><h1><span class="h1-concurso"></span></h1><div id="home-resultados"></div><div id="resultado"></div><div id="analise"></div><div id="estatisticas"></div></body></html>';
const pedir = async (rota) => {
  const espera = [];
  const env = { ASSETS: { fetch: async () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0, must-revalidate' } }) } };
  const resp = await worker.fetch(new Request(`https://pimba.com.br${rota}`), env, { waitUntil: (p) => espera.push(p) });
  await Promise.all(espera);
  return resp;
};

for (const rota of ['/', '/resultados/', '/resultados/mega-sena/', '/resultados/mega-sena/2900/']) {
  test(`HTML de ${rota} não fica guardado no celular (Cache-Control: no-cache)`, async () => {
    const r = await pedir(rota);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('Cache-Control'), 'no-cache');
  });
}

test('service worker: página sempre pedida ao servidor, sem o cache HTTP do celular', () => {
  const sw = serviceWorker('9.9.9');
  assert.ok(sw.includes("fetch(new Request(req, { cache: 'no-cache' }))"));
  assert.ok(!/\bfetch\(req\)\s*\.then\(\(r\) => \{\s*if \(r\.ok && !r\.redirected\)/.test(sw));
  assert.ok(sw.includes('self.skipWaiting()') && sw.includes('self.clients.claim()'));
  assert.ok(sw.includes("n.startsWith('pimba-') && n !== VERSAO")); // apaga caches das versões anteriores
  assert.ok(sw.includes("url.searchParams.has('v')")); // só arquivo versionado sai direto do cache
  new Function(sw.replace(/^\/\/.*$/m, '').replace(/self\./g, 'globalThis.__self.')); // sintaxe válida
});

test('navegador: procura versão nova ao voltar para a aba e recarrega quando ela assume', () => {
  const js = readFileSync('assets/js/app.js', 'utf8');
  assert.ok(js.includes("updateViaCache: 'none'"));
  assert.ok(js.includes('reg.update()'));
  assert.ok(js.includes("'controllerchange'"));
  assert.ok(js.includes("'pageshow'"));
});

test('celular: faixa para trocar o atalho com selo do Chrome pelo app instalado', () => {
  const js = readFileSync('assets/js/app.js', 'utf8');
  assert.ok(js.includes("className = 'faixa-instalar'"));
  assert.ok(js.includes("matchMedia('(pointer: coarse)')"));
  assert.ok(js.includes("classList.contains('modo-app')) return")); // nunca dentro do app Android
  assert.ok(readFileSync('assets/css/style.css', 'utf8').includes('.faixa-instalar {'));
});
