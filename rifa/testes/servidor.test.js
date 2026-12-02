'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { carregarBackend } = require('./gas-mock');

const S = 'senha-teste-123';

function novo() {
  const b = carregarBackend();
  b.prepararPlanilha();
  b.definirConfig('SENHA', S);
  return b;
}

test('estrutura inicial: config padrão, 200 números, 5 prêmios', () => {
  const b = novo();
  const e = b.obterEstado(S);
  assert.equal(e.config.totalNumeros, 200);
  assert.equal(e.config.premios.length, 5);
  assert.deepEqual(e.vendas, []);
  assert.deepEqual(e.sorteios, []);
  const abaNumeros = b._ss.getSheetByName('Números');
  assert.equal(abaNumeros.getLastRow(), 201);
});

test('registra venda e grava na planilha', () => {
  const b = novo();
  const e = b.registrarVenda(S, { comprador: '  Maria  Silva ', telefone: '+55 47 99999-0000', numeros: [7, '12', 3, 7] });
  assert.equal(e.vendas.length, 1);
  assert.deepEqual(e.vendas[0].numeros, [3, 7, 12]);
  assert.equal(e.vendas[0].comprador, 'Maria Silva');
  assert.equal(e.vendas[0].telefone, '+55 47 99999-0000');
  const linha = b._ss.getSheetByName('Vendas')._linhas[1];
  assert.equal(linha[4], '3, 7, 12');
  assert.equal(linha[5], 3);
  assert.equal(linha[6], 30);
  const n7 = b._ss.getSheetByName('Números')._linhas[7];
  assert.deepEqual(n7.slice(0, 3), [7, 'Vendido', 'Maria Silva']);
});

test('não permite vender número já vendido', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [10, 11] });
  assert.throws(() => b.registrarVenda(S, { comprador: 'João', numeros: [9, 11] }), /já vendido.*11 \(Ana\)/);
  assert.equal(b.obterEstado(S).vendas.length, 1);
});

test('valida nome, faixa e formato dos números', () => {
  const b = novo();
  assert.throws(() => b.registrarVenda(S, { comprador: '', numeros: [1] }), /nome do comprador/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: [] }), /ao menos um/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: [0] }), /fora da faixa/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: [201] }), /fora da faixa/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: ['1.5'] }), /inválido/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: 'abc' }), /inválida/);
});

test('texto que parece fórmula é protegido', () => {
  const b = novo();
  const e = b.registrarVenda(S, { comprador: '=IMPORTXML("x")', telefone: '-1', numeros: [1] });
  assert.equal(e.vendas[0].comprador, '=IMPORTXML("x")');
});

test('exclui venda e libera números', () => {
  const b = novo();
  let e = b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2] });
  b.registrarVenda(S, { comprador: 'Bia', numeros: [3] });
  e = b.excluirVenda(S, e.vendas[0].id);
  assert.equal(e.vendas.length, 1);
  assert.equal(e.vendas[0].comprador, 'Bia');
  e = b.registrarVenda(S, { comprador: 'Caio', numeros: [1] });
  assert.equal(e.vendas.length, 2);
});

test('sorteio: 5 prêmios, só números vendidos, sem repetir', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [5, 50, 150] });
  b.registrarVenda(S, { comprador: 'Bia', numeros: [77, 100, 199, 200] });
  const vendidos = new Set([5, 50, 150, 77, 100, 199, 200]);
  const sorteados = [];
  for (let i = 1; i <= 5; i++) {
    const r = b.sortear(S);
    assert.equal(r.resultado.ordem, i);
    assert.ok(vendidos.has(r.resultado.numero), 'número não vendido sorteado');
    assert.equal(r.resultado.concorrentes, 7 - (i - 1));
    sorteados.push(r.resultado.numero);
  }
  assert.equal(new Set(sorteados).size, 5);
  assert.throws(() => b.sortear(S), /Todos os prêmios/);
  const e = b.obterEstado(S);
  assert.equal(e.sorteios.length, 5);
  assert.deepEqual(e.sorteios.map((s) => s.numero), sorteados);
});

test('após o início do sorteio, vendas e exclusões ficam bloqueadas', () => {
  const b = novo();
  const e = b.registrarVenda(S, { comprador: 'Ana', numeros: [1] });
  b.sortear(S);
  assert.throws(() => b.registrarVenda(S, { comprador: 'Bia', numeros: [2] }), /encerradas/);
  assert.throws(() => b.excluirVenda(S, e.vendas[0].id), /sorteio começou/);
});

test('sem números vendidos não sorteia; esgotados os concorrentes também não', () => {
  const b = novo();
  assert.throws(() => b.sortear(S), /Não há números vendidos/);
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2] });
  b.sortear(S);
  b.sortear(S);
  assert.throws(() => b.sortear(S), /Não há números vendidos/);
});

test('reiniciar sorteios limpa resultados e registra auditoria', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2, 3] });
  b.sortear(S);
  b.sortear(S);
  const e = b.reiniciarSorteios(S);
  assert.equal(e.sorteios.length, 0);
  const acoes = b._ss.getSheetByName('Auditoria')._linhas.slice(1).map((l) => l[2]);
  assert.deepEqual(acoes, ['VENDA', 'SORTEIO', 'SORTEIO', 'REINÍCIO DOS SORTEIOS']);
  assert.equal(b.sortear(S).resultado.ordem, 1);
});

test('prepararPlanilha gera senha forte de administrador', () => {
  const b = carregarBackend();
  b.prepararPlanilha();
  const linha = b._ss.getSheetByName('Config')._linhas.find((l) => l && l[0] === 'SENHA');
  assert.match(linha[1], /^[A-Za-z0-9]{12}$/);
  assert.equal(b.entrarAdmin(linha[1]).admin, true);
});

test('admin: toda operação de escrita exige a senha', () => {
  const b = novo();
  assert.throws(() => b.entrarAdmin(''), /SENHA_INVALIDA/);
  assert.throws(() => b.obterEstado('errada'), /SENHA_INVALIDA/);
  assert.throws(() => b.registrarVenda('errada', { comprador: 'A', numeros: [1] }), /SENHA_INVALIDA/);
  assert.throws(() => b.registrarVenda(undefined, { comprador: 'A', numeros: [1] }), /SENHA_INVALIDA/);
  assert.throws(() => b.excluirVenda('x', 'ID'), /SENHA_INVALIDA/);
  assert.throws(() => b.sortear(''), /SENHA_INVALIDA/);
  assert.throws(() => b.reiniciarSorteios('senha-teste-12'), /SENHA_INVALIDA/);
  assert.throws(() => b.sortear('senha-teste-1234'), /SENHA_INVALIDA/);
  assert.equal(b.obterEstadoPublico().vendas.length, 0);
});

test('admin: senha vazia ou curta desativa a administração', () => {
  const b = novo();
  b.definirConfig('SENHA', '');
  assert.throws(() => b.entrarAdmin(''), /Administração desativada/);
  b.definirConfig('SENHA', '1234567');
  assert.throws(() => b.sortear('1234567'), /Administração desativada/);
  b.definirConfig('SENHA', '12345678');
  assert.equal(b.entrarAdmin('12345678').admin, true);
});

test('visão pública: sem telefone, observação nem sobrenome completo', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Maria da Silva Souza', telefone: '47 99999-0000', observacao: 'pix', numeros: [5, 6] });
  b.registrarVenda(S, { comprador: 'Zé', numeros: [9] });
  b.sortear(S);
  const p = b.obterEstadoPublico();
  assert.equal(p.admin, false);
  assert.deepEqual(p.vendas.map((v) => v.comprador).sort(), ['Maria S.', 'Zé']);
  const json = JSON.stringify(p);
  assert.ok(!json.includes('99999'), 'vazou telefone');
  assert.ok(!json.includes('pix'), 'vazou observação');
  assert.ok(!json.includes('Souza'), 'vazou sobrenome');
  assert.equal(p.sorteios.length, 1);
  assert.equal(p.historico.length, 1);
  assert.match(p.historico[0].detalhes, /1º prêmio .* nº \d+ entre 3 números/);
  assert.equal(p.config.urlCodigo, 'https://github.com/ricxJr/rifa');
  assert.ok(p.config.versao);
});

test('visão pública: cache é invalidado após escrita', () => {
  const b = novo();
  assert.equal(b.obterEstadoPublico().vendas.length, 0);
  assert.ok(b._cache.size > 0);
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1] });
  assert.equal(b.obterEstadoPublico().vendas.length, 1);
});

test('histórico público mostra reinícios (não dá para sortear escondido)', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2, 3] });
  b.sortear(S);
  b.reiniciarSorteios(S);
  b.sortear(S);
  const h = b.obterEstadoPublico().historico.map((x) => x.acao);
  assert.deepEqual(h, ['SORTEIO', 'REINÍCIO DOS SORTEIOS', 'SORTEIO']);
});

test('config personalizada: total, valor com vírgula e prêmios', () => {
  const b = novo();
  b.definirConfig('TOTAL_NUMEROS', 50);
  b.definirConfig('VALOR_NUMERO', '2,50');
  b.definirConfig('PREMIO_3', '');
  b.definirConfig('PREMIO_6', 'Bônus');
  const e = b.obterEstado(S);
  assert.equal(e.config.totalNumeros, 50);
  assert.equal(e.config.valorNumero, 2.5);
  assert.deepEqual(e.config.premios, ['1º prêmio', '2º prêmio', '4º prêmio', '5º prêmio', 'Bônus']);
  assert.throws(() => b.registrarVenda(S, { comprador: 'A', numeros: [51] }), /fora da faixa/);
});

test('trava concorrente: operação falha com mensagem amigável se ocupado', () => {
  const b = novo();
  const trava = b._ctx.LockService.getScriptLock();
  trava.tryLock();
  assert.throws(() => b.registrarVenda(S, { comprador: 'A', numeros: [1] }), /ocupado/);
  trava.releaseLock();
});

test('gerador aleatório: rejeição elimina viés (UUID controlado)', () => {
  // 2^48 = 281474976710656. Para max = 3, limite = 2^48 - 1. O valor 0xffffffffffff
  // (>= limite) deve ser rejeitado e o próximo aceito.
  const uuids = ['ffffffff-ffff-4fff-8fff-ffffffffffff', '00000000-0005-4000-8000-000000000000'];
  const b = carregarBackend({ getUuid: () => uuids.shift() || '00000000-0000-4000-8000-000000000000' });
  assert.equal(b._ctx.inteiroAleatorio_(3), 5 % 3);
});

test('distribuição do sorteio é uniforme (qui-quadrado)', () => {
  const b = carregarBackend();
  const k = 7;
  const n = 70000;
  const cont = new Array(k).fill(0);
  for (let i = 0; i < n; i++) cont[b._ctx.inteiroAleatorio_(k)]++;
  const esperado = n / k;
  const qui2 = cont.reduce((s, c) => s + ((c - esperado) ** 2) / esperado, 0);
  // gl = 6; valor crítico p=0.001 ≈ 22.46
  assert.ok(qui2 < 22.46, 'qui² = ' + qui2 + ' contagens ' + cont);
});

test('sorteio cobre todos os números vendidos ao longo de várias rodadas', () => {
  const vistos = new Set();
  for (let rodada = 0; rodada < 200; rodada++) {
    const b = novo();
    b.registrarVenda(S, { comprador: 'A', numeros: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
    vistos.add(b.sortear(S).resultado.numero);
  }
  assert.equal(vistos.size, 10);
});
