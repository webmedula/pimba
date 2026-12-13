// Pimba v1.8.0 — testes: link direto dos bolões da lotérica parceira no Loterias CAIXA (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { SITE } from '../src/config.js';
import { blocoParceiro, linkBoloesLoterica, linkCota, PORTAL_CAIXA } from '../scripts/parceiro.mjs';

execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'ignore' });
const ler = (rota) => readFileSync(`dist${rota}index.html`, 'utf8');
const LINK = 'https://www.loteriasonline.caixa.gov.br/silce-web/#/bolao-caixa/008414';

test('versão 1.8.0', () => {
  assert.equal(SITE.versao, '1.8.0');
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).version, '1.8.0');
  assert.match(readFileSync('CHANGELOG.md', 'utf8'), /^## v1\.8\.0 — /m);
});

test('código da lotérica vira o link da página de bolões dela, com 6 dígitos', () => {
  assert.equal(linkBoloesLoterica('8414'), LINK);
  assert.equal(linkBoloesLoterica('008414'), LINK);
  assert.equal(linkBoloesLoterica(''), '');
  assert.throws(() => linkBoloesLoterica('12345678'), /6 dígitos/);
});

test('ordem do link: manual > código > portal', () => {
  const p = { ativo: true, nome: 'X', codigoLotericaCaixa: '8414', linkBoloesCaixa: '' };
  assert.equal(linkCota(p), LINK);
  assert.equal(linkCota({ ...p, linkBoloesCaixa: 'https://www.loteriasonline.caixa.gov.br/silce-web/#/outro' }), 'https://www.loteriasonline.caixa.gov.br/silce-web/#/outro');
  assert.equal(linkCota({ ...p, codigoLotericaCaixa: '' }), PORTAL_CAIXA);
  const html = blocoParceiro(p);
  assert.ok(html.includes('Ver bolões no Loterias CAIXA'));
  assert.ok(!html.includes('abra <strong>Bolões</strong>'));
});

test('home e /boloes/ levam direto aos bolões da Sorte Milionária, sem o nome Neo Broker', () => {
  assert.equal(SITE.parceiro.codigoLotericaCaixa, '008414');
  for (const rota of ['/', '/boloes/']) {
    const html = ler(rota);
    assert.ok(html.includes(`href="${LINK}"`), rota);
    assert.ok(!/neo broker/i.test(html), rota);
  }
});
