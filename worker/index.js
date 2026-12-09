// Pimba v1.7.0 — Cloudflare Worker
// - /.well-known/assetlinks.json → liga o app Android (TWA) ao site, a partir de SITE.app.sha256
// - Serve os arquivos estáticos de dist/ (binding ASSETS)
// - /api/resultado/:slug[/:concurso] e /api/resultados → proxy da API da Caixa, normalizado e com cache
// - /api/estatisticas/:slug?n=50 → números mais/menos sorteados nos últimos N concursos (histórico em cache)
// - /resultados/:slug/ e /resultados/:slug/:concurso/ → página renderizada no servidor (bom para SEO)
// - /estatisticas/:slug/ → página de estatísticas renderizada no servidor
// - v1.7.0: / e /resultados/ chegam com os cards já preenchidos; a página de cada loteria traz a análise do concurso;
//   concursos antigos (/resultados/:slug/:concurso/) ficam fora do Google (noindex) e sem anúncio

import { LOTERIAS, POR_SLUG } from '../assets/js/loterias.js';
import { normalizar, renderCard, renderResultado, seo } from '../assets/js/render.js';
import { renderAnalise } from '../assets/js/analise.js';
import { SITE } from '../src/config.js';
import { assetLinks } from '../scripts/app.mjs';
import { JANELA_MAX, JANELA_PADRAO, compactar, expandir, calcularEstatisticas, janelaValida, renderEstatisticas, temEstatistica } from '../assets/js/stats.js';

// v1.6.4: o próprio site da CAIXA (loterias.caixa.gov.br, arquivo /Style Library/json/params.txt) usa o servicebus3.
// Em 26/11/2026 o servicebus2 dava erro 500 em toda consulta da Super Sete, enquanto o servicebus3 respondia.
// Tenta o servicebus3 primeiro e, se falhar, o servicebus2.
const CAIXA_BASES = [
  'https://servicebus3.caixa.gov.br/portaldeloterias/api',
  'https://servicebus2.caixa.gov.br/portaldeloterias/api',
];
const basesCaixa = (env) => (env.CAIXA_API_BASE ? [env.CAIXA_API_BASE] : CAIXA_BASES);
const TTL_ULTIMO = 300; // 5 min para o último concurso
const TTL_ANTIGO = 60 * 60 * 24 * 30; // 30 dias para concursos já apurados
// v1.6.3: um pedido à CAIXA que não responde em 8 s é dado como falho. Sem isso, uma loteria travada
// (a API da Super Sete chegou a ficar fora enquanto as outras respondiam) segurava a fila de 4 da home.
const TEMPO_MAX_CAIXA = 8000;

// Busca direto na Caixa, sem passar pelo cache (usado para montar o histórico das estatísticas).
async function buscarCaixaDireto(lot, concurso, env) {
  const raw = await baixarCaixa(lot, concurso, env);
  return normalizar(raw, lot);
}

async function baixarCaixa(lot, concurso, env, base = basesCaixa(env)[0]) {
  const url = `${base}/${lot.api}${concurso ? `/${concurso}` : ''}`;
  const resp = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; PimbaBot/1.0; +https://pimba.com.br)',
    },
    cf: { cacheTtl: 60 },
    signal: AbortSignal.timeout(TEMPO_MAX_CAIXA),
  });
  if (!resp.ok) throw new Error(`Caixa respondeu ${resp.status}`);
  const texto = await resp.text();
  let raw;
  try {
    raw = JSON.parse(texto);
  } catch {
    throw new Error('Caixa não devolveu JSON');
  }
  return raw;
}

// Último concurso: uma entrada de cache por loteria, guardada por TTL_RESERVA, com a hora em que foi salva.
// - até TTL_ULTIMO: devolve direto do cache;
// - depois disso: busca na Caixa (com 1 nova tentativa); se a Caixa falhar, devolve a última cópia boa
//   marcada com `desatualizado: true`, em vez de "Resultado indisponível".
// - v1.6.3: sem cópia boa (cache vazio naquele data center), usa o concurso mais novo do histórico das
//   estatísticas (guardado 30 dias). Só busca o histórico quando a CAIXA falhou.
// Custo normal: no máximo 1 match + 2 fetch + 1 put por loteria (44 subrequests para as 11, abaixo do limite de 50).
const TTL_RESERVA = 60 * 60 * 24 * 30; // v1.6.3: era 7 dias; a CAIXA pode deixar uma loteria fora por dias

// Histórico das estatísticas que já está no cache (sem buscar nada na CAIXA). [] se não houver.
async function historicoGuardado(lot) {
  const emCache = await caches.default.match(new Request(`https://cache.pimba/hist/${lot.api}`)).catch(() => null);
  const hist = emCache ? await emCache.json().catch(() => null) : null;
  return Array.isArray(hist) ? hist : [];
}

async function reservaDoHistorico(lot) {
  const hist = await historicoGuardado(lot);
  const h = Array.isArray(hist) ? hist.reduce((a, b) => (!a || b.c > a.c ? b : a), null) : null;
  return h ? expandir(h, lot) : null;
}
const ESPERA_RETENTATIVA = 400;
const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

// A nova tentativa vai para o outro servidor da CAIXA (servicebus2), quando há; continua no máximo 2 fetch.
async function baixarComRetentativa(lot, concurso, env) {
  const bases = basesCaixa(env);
  try {
    return await baixarCaixa(lot, concurso, env, bases[0]);
  } catch {
    await esperar(ESPERA_RETENTATIVA);
    return baixarCaixa(lot, concurso, env, bases[1] || bases[0]);
  }
}

async function buscarUltimo(lot, env, ctx) {
  const cache = caches.default;
  const chave = new Request(`https://cache.pimba/v2/${lot.api}/ultimo`);
  const emCache = await cache.match(chave).catch(() => null);
  const salvo = emCache ? await emCache.json().catch(() => null) : null;
  if (salvo?.dados && Date.now() - salvo.em < TTL_ULTIMO * 1000) return salvo.dados;

  try {
    const dados = normalizar(await baixarComRetentativa(lot, null, env), lot);
    // Nunca volta para um concurso anterior (a Caixa às vezes responde com o penúltimo logo após o sorteio).
    if (salvo?.dados && salvo.dados.concurso > dados.concurso) return salvo.dados;
    const corpo = JSON.stringify({ em: Date.now(), dados });
    ctx.waitUntil(cache.put(chave, new Response(corpo, { headers: { 'Cache-Control': `public, max-age=${TTL_RESERVA}` } })).catch(() => {}));
    return dados;
  } catch (e) {
    if (salvo?.dados) return { ...salvo.dados, desatualizado: true };
    const doHistorico = await reservaDoHistorico(lot);
    if (doHistorico) return doHistorico;
    throw e;
  }
}

async function buscarCaixa(lot, concurso, env, ctx) {
  if (!concurso) return buscarUltimo(lot, env, ctx);
  const cache = caches.default;
  const chave = new Request(`https://cache.pimba/${lot.api}/${concurso}`);
  const emCache = await cache.match(chave);
  if (emCache) return emCache.json();

  const raw = await baixarComRetentativa(lot, concurso, env);
  const dados = normalizar(raw, lot);
  const ttl = !raw.ultimoConcurso ? TTL_ANTIGO : TTL_ULTIMO;
  ctx.waitUntil(
    cache.put(chave, new Response(JSON.stringify(dados), { headers: { 'Cache-Control': `public, max-age=${ttl}` } })),
  );
  return dados;
}

// Roda as tarefas com no máximo `limite` ao mesmo tempo: a Caixa costuma recusar rajadas de 11 pedidos simultâneos.
async function emLotes(itens, limite, fn) {
  const saida = new Array(itens.length);
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      saida[i] = await fn(itens[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhador));
  return saida;
}

// ---------- estatísticas ----------
// O plano grátis do Workers permite 50 subrequests (fetch + Cache API) por requisição. Por isso o histórico dos
// últimos JANELA_MAX concursos fica numa única entrada de cache por loteria e é completado aos poucos:
// no máximo MAX_BUSCAS concursos novos por requisição (normalmente só 1, o concurso que acabou de sair).
const MAX_BUSCAS = 36;
const TTL_HIST = 60 * 60 * 24 * 30;

async function historico(lot, env, ctx) {
  const ultimo = await buscarCaixa(lot, null, env, ctx);
  const cache = caches.default;
  const chave = new Request(`https://cache.pimba/hist/${lot.api}`);
  const emCache = await cache.match(chave);
  const salvo = emCache ? await emCache.json().catch(() => []) : [];
  const porConcurso = new Map(salvo.map((h) => [h.c, h]));
  porConcurso.set(ultimo.concurso, compactar(ultimo));

  const menor = Math.max(1, ultimo.concurso - JANELA_MAX + 1);
  const faltam = [];
  for (let c = ultimo.concurso; c >= menor; c--) if (!porConcurso.has(c)) faltam.push(c);
  const lote = faltam.slice(0, MAX_BUSCAS);
  for (let i = 0; i < lote.length; i += 6) {
    const grupo = await Promise.all(lote.slice(i, i + 6).map((c) => buscarCaixaDireto(lot, c, env).catch(() => null)));
    for (const r of grupo) if (r) porConcurso.set(r.concurso, compactar(r));
  }

  const hist = [...porConcurso.values()].filter((h) => h.c >= menor).sort((a, b) => b.c - a.c);
  const mudou = !emCache || hist.length !== salvo.length || hist[0]?.c !== salvo[0]?.c;
  if (mudou) {
    ctx.waitUntil(cache.put(chave, new Response(JSON.stringify(hist), { headers: { 'Cache-Control': `public, max-age=${TTL_HIST}` } })));
  }
  return { hist, ultimo: ultimo.concurso };
}

async function estatisticas(lot, janela, env, ctx) {
  const { hist, ultimo } = await historico(lot, env, ctx);
  const est = calcularEstatisticas(hist, lot, janela);
  est.parcial = est.concursos < Math.min(janela, ultimo);
  return est;
}

const json = (obj, status = 200, maxAge = 120) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': status === 200 && maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });

async function api(url, env, ctx) {
  const partes = url.pathname.split('/').filter(Boolean); // ['api', 'resultado', slug, n]
  if (partes[1] === 'resultados') {
    const todos = await emLotes(LOTERIAS, 4, (l) => buscarCaixa(l, null, env, ctx).catch(() => null));
    // Resposta incompleta ou com cópia antiga: o navegador não guarda, para tentar de novo logo.
    const completo = todos.every((d) => d && !d.desatualizado);
    return json(Object.fromEntries(LOTERIAS.map((l, i) => [l.slug, todos[i]])), 200, completo ? 60 : 0);
  }
  if (partes[1] === 'resultado') {
    const lot = POR_SLUG[partes[2]];
    if (!lot) return json({ erro: 'Loteria não encontrada' }, 404);
    const n = partes[3] ? parseInt(partes[3], 10) : null;
    if (partes[3] && !(n > 0)) return json({ erro: 'Concurso inválido' }, 400);
    try {
      const d = await buscarCaixa(lot, n, env, ctx);
      return json(d, 200, n && !d.ultimo ? 86400 : d.desatualizado ? 0 : 60);
    } catch (e) {
      return json({ erro: 'Não foi possível consultar a Caixa agora.', detalhe: String(e.message || e) }, 502);
    }
  }
  if (partes[1] === 'estatisticas') {
    const lot = POR_SLUG[partes[2]];
    if (!lot || !temEstatistica(lot)) return json({ erro: 'Loteria sem estatísticas' }, 404);
    try {
      const est = await estatisticas(lot, janelaValida(url.searchParams.get('n')), env, ctx);
      return json(est, 200, est.parcial ? 10 : 300);
    } catch (e) {
      return json({ erro: 'Não foi possível consultar a Caixa agora.', detalhe: String(e.message || e) }, 502);
    }
  }
  return json({ erro: 'Rota não encontrada' }, 404);
}

async function paginaEstatisticas(req, url, env, ctx) {
  const m = url.pathname.match(/^\/estatisticas\/([a-z-]+)\/?$/);
  const lot = m && POR_SLUG[m[1]];
  if (!lot || !temEstatistica(lot)) return env.ASSETS.fetch(req);
  if (!url.pathname.endsWith('/')) return Response.redirect(`${url.origin}${url.pathname}/`, 301);
  const template = await env.ASSETS.fetch(new Request(new URL(`/estatisticas/${lot.slug}/`, url.origin)));
  if (!template.ok) return template;

  let est;
  try {
    est = await estatisticas(lot, JANELA_PADRAO, env, ctx);
  } catch {
    return template; // o navegador tenta buscar sozinho
  }
  if (est.parcial) return template;
  const resp = new HTMLRewriter()
    .on('#estatisticas', {
      element: (el) => {
        el.setAttribute('data-ssr', '1');
        el.setInnerContent(renderEstatisticas(est, lot), { html: true });
      },
    })
    .transform(template);
  const headers = new Headers(resp.headers);
  headers.set('Cache-Control', 'no-cache'); // v1.7.1: HTML nunca fica guardado no celular
  return new Response(resp.body, { status: 200, headers });
}

// Tira o script e os espaços do AdSense de uma página.
const semAnuncio = (rw) =>
  rw
    .on('script[src*="adsbygoogle"]', { element: (el) => el.remove() })
    .on('aside.ad-slot', { element: (el) => el.remove() });

// v1.7.0 — home e /resultados/ com os cards do último concurso já no HTML (antes chegavam com "Carregando…" e só
// eram preenchidos pelo navegador). Se a CAIXA demorar mais que TEMPO_MAX_CARDS, entrega a página como antes.
const TEMPO_MAX_CARDS = 3000;
async function paginaComCards(req, env, ctx) {
  const template = await env.ASSETS.fetch(req);
  if (!template.ok || !(template.headers.get('Content-Type') || '').includes('text/html')) return template;
  const todos = await Promise.race([
    emLotes(LOTERIAS, 4, (l) => buscarCaixa(l, null, env, ctx).catch(() => null)),
    esperar(TEMPO_MAX_CARDS).then(() => null),
  ]);
  if (!todos || todos.every((d) => !d)) return template;
  const cards = LOTERIAS.map((l, i) => renderCard(todos[i], l).replace('<article ', `<article data-card="${l.slug}" `)).join('');
  const resp = new HTMLRewriter()
    .on('#home-resultados', {
      element: (el) => {
        el.setAttribute('data-ssr', '1');
        el.setInnerContent(cards, { html: true });
      },
    })
    .transform(template);
  const headers = new Headers(resp.headers);
  headers.set('Cache-Control', todos.every((d) => d && !d.desatualizado) ? 'no-cache' : 'no-store'); // v1.7.1: era max-age=60
  return new Response(resp.body, { status: 200, headers });
}

async function paginaResultado(req, url, env, ctx) {
  const m = url.pathname.match(/^\/resultados\/([a-z-]+)\/(?:(\d+)\/?)?$/);
  if (!m) return env.ASSETS.fetch(req);
  const lot = POR_SLUG[m[1]];
  if (!lot) return env.ASSETS.fetch(req);
  if (!url.pathname.endsWith('/')) return Response.redirect(`${url.origin}${url.pathname}/`, 301);
  const n = m[2] ? parseInt(m[2], 10) : null;

  const template = await env.ASSETS.fetch(new Request(new URL(`/resultados/${lot.slug}/`, url.origin)));
  if (!template.ok) return template;

  let dados = null;
  try {
    dados = await buscarCaixa(lot, n, env, ctx);
  } catch {
    // Sem dados: entrega o template e o navegador tenta buscar sozinho.
    if (n) {
      return semAnuncio(new HTMLRewriter()
        .on('#resultado', { element: (el) => el.setAttribute('data-concurso', String(n)) })
        .on('#analise', { element: (el) => el.setAttribute('data-concurso', String(n)) })
        .on('meta[name="robots"]', { element: (el) => el.setAttribute('content', 'noindex,follow') }))
        .transform(template);
    }
    return template;
  }
  const hist = await historicoGuardado(lot);

  const meta = seo(dados, lot);
  const canonical = `${url.origin}/resultados/${lot.slug}/${dados.concurso}/`;
  const html = renderResultado(dados, lot);
  const analise = renderAnalise(dados, lot, hist);
  let rw = new HTMLRewriter()
    .on('title', { element: (el) => el.setInnerContent(meta.title) })
    .on('meta[name="description"]', { element: (el) => el.setAttribute('content', meta.description) })
    .on('meta[property="og:title"]', { element: (el) => el.setAttribute('content', meta.title) })
    .on('meta[property="og:description"]', { element: (el) => el.setAttribute('content', meta.description) })
    .on('link[rel="canonical"]', { element: (el) => el.setAttribute('href', n ? canonical : `${url.origin}/resultados/${lot.slug}/`) })
    .on('h1 .h1-concurso', { element: (el) => el.setInnerContent(` — concurso ${dados.concurso}`) })
    .on('#resultado', {
      element: (el) => {
        el.setAttribute('data-ssr', '1');
        el.setInnerContent(html, { html: true });
      },
    })
    .on('#analise', {
      element: (el) => {
        el.setAttribute('data-ssr', '1');
        el.setInnerContent(analise, { html: true });
      },
    });
  // v1.7.0: a página de um concurso específico repete a do último resultado com outros números. Para o Google
  // (e para o AdSense) ela não é conteúdo novo: fica fora do índice, sem anúncio, mas os links continuam valendo.
  if (n) {
    rw = semAnuncio(rw.on('meta[name="robots"]', { element: (el) => el.setAttribute('content', 'noindex,follow') }));
  }
  const resp = rw.transform(template);

  const headers = new Headers(resp.headers);
  // v1.7.1: HTML sempre revalidado (antes ficava até 1 dia no celular e misturava página velha com JS novo).
  // Os dados da CAIXA continuam guardados no Worker, então isso não aumenta os pedidos à CAIXA.
  headers.set('Cache-Control', dados.desatualizado ? 'no-store' : 'no-cache');
  return new Response(resp.body, { status: 200, headers });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    // www → raiz
    if (url.hostname.startsWith('www.')) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }

    if (url.pathname === '/.well-known/assetlinks.json') {
      const links = assetLinks(SITE.app);
      return links ? json(links, 200, 3600) : json({ erro: 'App Android ainda sem impressão digital (SITE.app.sha256)' }, 404);
    }
    if (url.pathname.startsWith('/api/')) return api(url, env, ctx);
    if (url.pathname === '/' || url.pathname === '/resultados/') return paginaComCards(req, env, ctx);
    if (url.pathname.startsWith('/resultados/')) return paginaResultado(req, url, env, ctx);
    if (url.pathname.startsWith('/estatisticas/')) return paginaEstatisticas(req, url, env, ctx);
    return env.ASSETS.fetch(req);
  },
};
