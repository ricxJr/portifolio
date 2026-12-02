/**
 * Teste ponta a ponta da interface: renderiza Index.html como o HtmlService faria
 * e liga google.script.run ao backend real (Codigo.gs) rodando no mock.
 * Uso: node ui.test.js [pasta-para-screenshots]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { carregarBackend } = require('./gas-mock');

const DIR = path.join(__dirname, '..', 'apps-script');
const SAIDA = process.argv[2];

function renderizarIndex() {
  const ler = (n) => fs.readFileSync(path.join(DIR, n + '.html'), 'utf8');
  const shim = `<script>
    window.google = { script: { run: (function criar(ok, falha) {
      return new Proxy({}, { get(_, fn) {
        if (fn === 'withSuccessHandler') return (h) => criar(h, falha);
        if (fn === 'withFailureHandler') return (h) => criar(ok, h);
        return (...args) => window.__gas(fn, args).then((r) => r.erro ? falha && falha(new Error(r.erro)) : ok && ok(r.valor));
      } });
    })() } };
  </script>`;
  return ler('Index').replace(/<\?!=\s*incluir\('(\w+)'\);\s*\?>/g, (_, n) => (n === 'App' ? shim : '') + ler(n));
}

async function main() {
  const backend = carregarBackend();
  backend.prepararPlanilha();
  backend.definirConfig('NOME_RIFA', 'Rifa da Festa Junina');
  backend.definirConfig('PREMIO_1', 'TV 50"');
  backend.definirConfig('PREMIO_2', 'Bicicleta');
  backend.definirConfig('PREMIO_3', 'Cesta de chocolates');
  backend.definirConfig('PREMIO_4', 'Vale-compras R$ 200');
  backend.definirConfig('PREMIO_5', 'Kit churrasco');
  const DONO = 'dono@exemplo.com';
  const TK = backend.entrar(DONO); // sessão "do servidor" para conferências do teste
  const codigoEnviado = (email) =>
    /(\d{6})/.exec(backend._emails.filter((m) => m.to === email).pop().subject)[1];
  async function loginUI(pg, email, codigoErrado) {
    await pg.click('#btn-entrar');
    await pg.fill('#login-email', email);
    await pg.click('#login-ok');
    await pg.waitForSelector('#login-passo-codigo:not([hidden])');
    const codigo = codigoEnviado(email);
    if (codigoErrado) {
      await pg.fill('#login-codigo', codigo === '000000' ? '111111' : '000000');
      await pg.click('#login-ok');
      await pg.waitForSelector('#login-erro:not([hidden])');
      assert.match(await pg.textContent('#login-erro'), /incorreto/);
    }
    await pg.fill('#login-codigo', codigo);
    await pg.click('#login-ok');
    await pg.waitForSelector('body.admin');
  }

  const browser = await chromium.launch();
  const erros = [];
  const shot = async (page, nome) => { if (SAIDA) await page.screenshot({ path: path.join(SAIDA, nome + '.png'), fullPage: true }); };

  async function abrir(opcoes) {
    const ctx = await browser.newContext(opcoes);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => erros.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts|ERR_/.test(m.text())) erros.push(m.text()); });
    await page.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
    await page.exposeFunction('__gas', (fn, args) => {
      try { return { valor: backend[fn](...args) }; } catch (e) { return { erro: e.message }; }
    });
    await page.setContent(renderizarIndex(), { waitUntil: 'load' });
    await page.waitForSelector('#app:not([hidden])');
    return page;
  }

  const page = await abrir({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });

  // Visitante: abre no modo público
  assert.equal(await page.isVisible('.aba[data-aba="cadastro"]'), false);
  assert.equal(await page.isVisible('#painel-conferir'), true);
  assert.equal(await page.isVisible('#btn-entrar'), true);
  await page.click('.aba[data-aba="sorteio"]');
  assert.equal(await page.isVisible('#btn-sortear'), false);
  assert.equal(await page.isVisible('#btn-reiniciar'), false);
  await shot(page, '0-publico');

  // Quem não é admin: recebe a mesma mensagem, mas nenhum e-mail é enviado
  const enviadosAntes = backend._emails.length;
  await page.click('#btn-entrar');
  await page.fill('#login-email', 'curioso@exemplo.com');
  await page.click('#login-ok');
  await page.waitForSelector('#login-passo-codigo:not([hidden])');
  assert.equal(backend._emails.length, enviadosAntes);
  await page.click('#login-cancelar');

  // Dono entra (código errado primeiro)
  await loginUI(page, DONO, true);
  assert.match(await page.textContent('#selo-admin'), /Dono · dono@exemplo.com/);
  assert.equal(await page.isVisible('.aba[data-aba="admins"]'), true);
  assert.equal(await page.isVisible('#painel-cadastro'), true);
  assert.equal(await page.locator('#grade-cadastro .num').count(), 200);
  assert.equal(await page.textContent('#titulo-rifa'), 'Rifa da Festa Junina');

  // Venda 1: clicando nos números
  await page.fill('#campo-comprador', 'Maria Souza');
  await page.fill('#campo-telefone', '(47) 99999-1111');
  for (const n of [7, 8, 9, 42]) await page.click(`#grade-cadastro .num[data-n="${n}"]`);
  assert.equal(await page.inputValue('#campo-numeros'), '7-9, 42');
  await page.click('#btn-registrar');
  await page.click('#dialogo-ok');
  await page.waitForSelector('.toast--ok');
  assert.equal(backend.obterEstado(TK).vendas.length, 1);
  assert.equal(await page.getAttribute('#grade-cadastro .num[data-n="42"]', 'disabled'), '');

  // Venda 2: digitando faixa + número já vendido (deve avisar e ignorar)
  await page.fill('#campo-comprador', 'João Pereira');
  await page.fill('#campo-numeros', '100-104, 42, 999');
  const aviso = await page.textContent('#aviso-numeros');
  assert.match(aviso, /999/);
  assert.match(aviso, /042/);
  assert.match(await page.textContent('#resumo-qtd'), /5 números · R\$\s?50,00/);
  await page.click('#btn-registrar');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#grade-cadastro .num.vendido').length === 9);

  // Venda 3: aleatórios
  await page.fill('#campo-comprador', 'Ana Lima');
  await page.fill('#campo-qtd-aleatoria', '6');
  await page.click('#btn-aleatorio');
  assert.equal(await page.locator('#grade-cadastro .num.sel').count(), 6);
  await page.click('#btn-registrar');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#grade-cadastro .num.vendido').length === 15);
  assert.equal(await page.textContent('#kpi-vendidos'), '15');
  assert.equal(await page.textContent('#kpi-compradores'), '3');

  // Conflito: outro vendedor vende o 150 por fora; esta tela tenta vender o 150
  await page.fill('#campo-comprador', 'Carlos');
  await page.click('#grade-cadastro .num[data-n="150"]').catch(() => {});
  const livre150 = !backend.obterEstado(TK).vendas.some((v) => v.numeros.includes(150));
  if (livre150) {
    backend.registrarVenda(TK, { comprador: 'Outro vendedor', numeros: [150] });
    await page.click('#btn-registrar');
    await page.click('#dialogo-ok');
    await page.waitForSelector('.toast--erro');
    assert.match(await page.textContent('.toast--erro'), /já vendido/);
    await page.waitForFunction(() => document.querySelector('#grade-cadastro .num[data-n="150"]').classList.contains('vendido'));
  }
  assert.equal(await page.inputValue('#campo-numeros'), '');
  await shot(page, '1-cadastro');

  // Conferir
  await page.click('.aba[data-aba="conferir"]');
  await page.fill('#campo-busca', '42');
  assert.equal(await page.locator('#lista-vendas .venda').count(), 1);
  assert.match(await page.textContent('#lista-vendas .venda'), /Maria Souza/);
  await page.fill('#campo-busca', 'joao');
  assert.match(await page.textContent('#lista-vendas .venda'), /João Pereira/);
  await page.fill('#campo-busca', '');
  await shot(page, '2-conferir');

  // Excluir venda do João
  const qtdAntes = backend.obterEstado(TK).vendas.length;
  await page.fill('#campo-busca', 'João');
  await page.click('#lista-vendas .venda [data-excluir]');
  await page.click('#dialogo-ok');
  await page.waitForFunction((n) => document.querySelector('#contagem-vendas').textContent === String(n), qtdAntes - 1);

  // Sorteio
  await page.click('.aba[data-aba="sorteio"]');
  const vendidos = new Set(backend.obterEstado(TK).vendas.flatMap((v) => v.numeros));
  for (let i = 1; i <= 5; i++) {
    await page.click('#btn-sortear');
    await page.click('#dialogo-ok');
    await page.waitForFunction((i) => document.querySelectorAll('.premio.feito').length === i, i, { timeout: 10000 });
    await page.waitForSelector('#display.revelado');
    await page.waitForFunction(() => !document.querySelector('#display').classList.contains('girando'));
    const s = backend.obterEstado(TK).sorteios[i - 1];
    assert.ok(vendidos.has(s.numero));
    assert.equal(Number(await page.textContent('#display-numero')), s.numero);
    if (i === 2) await shot(page, '3-sorteio');
  }
  assert.equal(await page.isDisabled('#btn-sortear'), true);
  assert.match(await page.textContent('#sorteio-premio'), /Todos os prêmios/);
  await shot(page, '4-sorteio-final');

  // Vendas bloqueadas após sorteio
  await page.click('.aba[data-aba="cadastro"]');
  assert.equal(await page.isVisible('#aviso-encerrado'), true);
  assert.equal(await page.isDisabled('#btn-registrar'), true);

  // Reinício exige digitar REINICIAR
  await page.click('.aba[data-aba="sorteio"]');
  await page.click('#btn-reiniciar');
  assert.equal(await page.isDisabled('#dialogo-ok'), true);
  await page.fill('#dialogo-campo', 'reiniciar');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('.premio.feito').length === 0);
  assert.equal(backend.obterEstado(TK).sorteios.length, 0);

  // Celular
  const cel = await abrir({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const larguras = await cel.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(larguras[0] <= larguras[1], 'rolagem horizontal no celular: ' + larguras);
  await shot(cel, '5-celular');

  // Visitante depois do sorteio: vê resultados, histórico e link do código, sem dados pessoais
  backend.sortear(TK);
  const pub = await abrir({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const p2 = pub;
  const corpo = await pub.textContent('body');
  assert.ok(!corpo.includes('99999-1111'), 'telefone visível ao público');
  assert.ok(!corpo.includes('Souza'), 'sobrenome visível ao público');
  assert.ok(corpo.includes('Maria S.'));
  await pub.click('.aba[data-aba="sorteio"]');
  assert.equal(await pub.locator('.premio.feito').count(), 1);
  await pub.click('.aba[data-aba="auditoria"]');
  assert.equal(await pub.getAttribute('#link-codigo', 'href'), 'https://github.com/ricxJr/rifa');
  assert.equal(await pub.locator('#lista-historico li').count(), 7); // 5 sorteios + reinício + 1 sorteio
  assert.equal(await pub.locator('#lista-historico li.reinicio').count(), 1);
  await shot(pub, '6-publico-auditoria');

  // Atualização automática: admin sorteia, visitante vê sem recarregar
  await pub.click('.aba[data-aba="sorteio"]');
  backend.sortear(TK);
  await pub.waitForFunction(() => document.querySelectorAll('.premio.feito').length === 2, null, { timeout: 25000 });

  // Dono cadastra um administrador pela tela
  await page.click('.aba[data-aba="admins"]');
  await page.fill('#campo-admin-email', 'Ajudante@Gmail.com');
  await page.click('#form-admin button[type="submit"]');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#lista-admins .venda').length === 2);
  await shot(page, '7-admins');

  // O novo admin entra: pode cadastrar, mas não vê a aba Admins
  const aj = await abrir({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await loginUI(aj, 'ajudante@gmail.com');
  assert.equal(await aj.isVisible('.aba[data-aba="cadastro"]'), true);
  assert.equal(await aj.isVisible('.aba[data-aba="admins"]'), false);
  assert.match(await aj.textContent('#selo-admin'), /Admin · ajudante@gmail.com/);

  // Dono remove: o ajudante perde o acesso na próxima ação
  await page.click('#lista-admins [data-remover-admin="ajudante@gmail.com"]');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#lista-admins .venda').length === 1);
  await aj.click('#btn-atualizar');
  await aj.waitForFunction(() => !document.body.classList.contains('admin'));
  assert.equal(await aj.isVisible('.aba[data-aba="cadastro"]'), false);

  // Admin sai
  await page.click('#btn-sair');
  await page.waitForFunction(() => !document.body.classList.contains('admin'));
  assert.equal(await page.isVisible('.aba[data-aba="cadastro"]'), false);

  // Utilitários do cliente
  const r = await p2.evaluate(() => [window.__rifa.interpretarNumeros('5 - 3, 10;x 0 201', 200), window.__rifa.compactar([1, 2, 3, 5, 7, 8])]);
  assert.deepEqual(r[0], { numeros: [3, 4, 5, 10], invalidos: ['x', '0', '201'] });
  assert.equal(r[1], '1-3, 5, 7-8');

  await browser.close();
  assert.deepEqual(erros, [], 'erros no console: ' + erros.join('\n'));
  console.log('UI OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
