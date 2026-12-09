// Pimba v1.7.1 — comportamento comum a todas as páginas
const btn = document.querySelector('.menu-btn');
const menu = document.getElementById('menu');
if (btn && menu) {
  btn.addEventListener('click', () => {
    const aberto = btn.getAttribute('aria-expanded') === 'true';
    btn.setAttribute('aria-expanded', String(!aberto));
    menu.classList.toggle('aberto', !aberto);
  });
}

// App (PWA): service worker e botão "Instalar o app" (só aparece quando o navegador permite instalar)
// v1.7.1: o celular deixa a aba "congelada" e, ao voltar, mostra a página como estava dias antes. Agora:
// - toda vez que a aba volta a aparecer, pergunta ao servidor se há versão nova do site (sw.js)
// - quando a versão nova assume, recarrega a página (na hora, se ela acabou de abrir; senão, na próxima volta à aba)
// - home, páginas de resultado e estatísticas recarregam sozinhas se ficaram mais de 10 min escondidas
const abertaEm = Date.now();
let escondidaEm = 0;
let versaoNova = false;
const recarregar = () => { versaoNova = false; location.reload(); };
if ('serviceWorker' in navigator) {
  const tinhaControle = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!tinhaControle) return; // primeira visita: o service worker só passou a cuidar da página, nada mudou
    if (Date.now() - abertaEm < 15000 && document.visibilityState === 'visible') recarregar();
    else versaoNova = true;
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch(() => {});
  });
}
const temResultado = /^\/(resultados\/|estatisticas\/|$)/.test(location.pathname); // home, resultados, estatísticas
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { escondidaEm = Date.now(); return; }
  if (versaoNova || (temResultado && escondidaEm && Date.now() - escondidaEm > 10 * 60 * 1000)) recarregar();
});
// Página restaurada do cache de "voltar" do navegador depois de muito tempo: busca de novo
window.addEventListener('pageshow', (e) => {
  if (e.persisted && (versaoNova || (temResultado && Date.now() - abertaEm > 10 * 60 * 1000))) recarregar();
});
const instalar = document.getElementById('instalar-app');
let pedido = null;
// v1.7.1: no celular, quem abre o Pimba pelo atalho antigo da tela inicial (ícone com selo do Chrome, que abre o
// Chrome antes) vê uma faixa para instalar o app de verdade: ícone sem selo, abre direto com a tela do Pimba.
const FAIXA = 'pimba-faixa-instalar';
let faixa = null;
function mostrarFaixa() {
  try { if (Date.now() - Number(localStorage.getItem(FAIXA) || 0) < 14 * 864e5) return; } catch { /* sem localStorage */ }
  if (!matchMedia('(pointer: coarse)').matches || faixa) return;
  faixa = document.createElement('div');
  faixa.className = 'faixa-instalar';
  faixa.setAttribute('role', 'region');
  faixa.setAttribute('aria-label', 'Instalar o app do Pimba');
  faixa.innerHTML = '<img src="/assets/img/app/icon-192.png" alt="" width="40" height="40"><p><strong>Instale o app do Pimba</strong><br>Abre direto, sem passar pelo Chrome.</p><button type="button" class="btn btn-primario btn-peq" data-instalar>Instalar</button><button type="button" class="faixa-fechar" aria-label="Fechar" data-fechar>×</button>';
  faixa.querySelector('[data-instalar]').addEventListener('click', () => instalar?.click());
  faixa.querySelector('[data-fechar]').addEventListener('click', () => {
    try { localStorage.setItem(FAIXA, String(Date.now())); } catch { /* sem localStorage */ }
    esconderFaixa();
  });
  document.body.append(faixa);
}
const esconderFaixa = () => { faixa?.remove(); faixa = null; };
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  pedido = e;
  if (document.documentElement.classList.contains('modo-app')) return;
  if (instalar) instalar.hidden = false;
  mostrarFaixa();
});
instalar?.addEventListener('click', async () => {
  if (!pedido) return;
  pedido.prompt();
  await pedido.userChoice.catch(() => null);
  pedido = null;
  instalar.hidden = true;
  esconderFaixa();
});
window.addEventListener('appinstalled', () => { if (instalar) instalar.hidden = true; esconderFaixa(); });
