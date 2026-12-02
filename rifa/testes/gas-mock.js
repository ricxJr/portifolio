/**
 * Simulação mínima dos serviços do Google Apps Script usados por Codigo.gs,
 * para testar o backend real em Node (sem acessar o Google).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function criarPlanilha() {
  const abas = new Map();

  function criarAba(nome) {
    const linhas = []; // linhas[r][c], base 0

    const ultimaLinha = () => {
      for (let r = linhas.length - 1; r >= 0; r--) {
        if ((linhas[r] || []).some((v) => v !== '' && v !== null && v !== undefined)) return r + 1;
      }
      return 0;
    };

    function intervalo(r, c, nr, nc) {
      const enfeite = () => api;
      const api = {
        getValues() {
          const out = [];
          for (let i = 0; i < nr; i++) {
            const linha = linhas[r - 1 + i] || [];
            const l = [];
            for (let j = 0; j < nc; j++) {
              const v = linha[c - 1 + j];
              l.push(v === undefined || v === null ? '' : v);
            }
            out.push(l);
          }
          return out;
        },
        setValues(vals) {
          if (vals.length !== nr || vals.some((l) => l.length !== nc)) throw new Error('Dimensões incompatíveis');
          vals.forEach((l, i) => {
            const idx = r - 1 + i;
            linhas[idx] = linhas[idx] || [];
            l.forEach((v, j) => {
              // Como no Sheets: apóstrofo inicial força texto e não é armazenado.
              if (typeof v === 'string' && v.startsWith("'")) v = v.slice(1);
              else if (typeof v === 'string' && /^=/.test(v)) throw new Error('Fórmula gravada sem proteção: ' + v);
              linhas[idx][c - 1 + j] = v;
            });
          });
          return api;
        },
        clearContent() {
          for (let i = 0; i < nr; i++) {
            const linha = linhas[r - 1 + i];
            if (linha) for (let j = 0; j < nc; j++) linha[c - 1 + j] = '';
          }
          return api;
        },
        setNumberFormat: enfeite, setFontWeight: enfeite, setBackground: enfeite, setFontColor: enfeite,
      };
      return api;
    }

    const aba = {
      getName: () => nome,
      getLastRow: ultimaLinha,
      getRange(a, b, c, d) {
        if (typeof a === 'string') return intervalo(1, 1, 1, 1); // notação A1 só usada p/ formatação
        return intervalo(a, b, c === undefined ? 1 : c, d === undefined ? 1 : d);
      },
      deleteRow(r) { linhas.splice(r - 1, 1); },
      setFrozenRows() {},
      _linhas: linhas,
    };
    return aba;
  }

  return {
    getId: () => 'planilha-teste',
    getSheetByName: (n) => abas.get(n) || null,
    insertSheet(n) {
      if (abas.has(n)) throw new Error('Aba já existe');
      const a = criarAba(n);
      abas.set(n, a);
      return a;
    },
    _abas: abas,
  };
}

function carregarBackend(opcoes = {}) {
  const ss = criarPlanilha();
  const props = {};
  let travado = false;
  const cache = new Map();
  const emails = [];
  const contexto = {
    console,
    Logger: { log() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: () => ss,
      flush() {},
      getUi() { throw new Error('Sem UI'); },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => props[k] || null,
        setProperty: (k, v) => { props[k] = v; },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock() { if (travado) return false; travado = true; return true; },
        releaseLock() { travado = false; },
      }),
    },
    Utilities: { getUuid: opcoes.getUuid || (() => crypto.randomUUID()), sleep() {} },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (cache.has(k) ? cache.get(k) : null),
        put: (k, v) => { cache.set(k, v); },
        remove: (k) => { cache.delete(k); },
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => '' }),
      getEffectiveUser: () => ({ getEmail: () => opcoes.dono || 'Dono@Exemplo.com' }),
    },
    MailApp: { sendEmail: (m) => { emails.push(m); } },
    HtmlService: {},
  };
  vm.createContext(contexto);
  const codigo = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Codigo.gs'), 'utf8');
  vm.runInContext(codigo, contexto, { filename: 'Codigo.gs' });
  // Converte resultado para JSON puro, como faz o google.script.run.
  const api = {};
  ['obterEstadoPublico', 'solicitarCodigo', 'confirmarCodigo', 'sair', 'adicionarAdmin', 'removerAdmin', 'obterEstado', 'registrarVenda', 'excluirVenda', 'sortear', 'reiniciarSorteios', 'prepararPlanilha']
    .forEach((fn) => {
      api[fn] = (...args) => {
        const r = contexto[fn](...JSON.parse(JSON.stringify(args)));
        return r === undefined ? undefined : JSON.parse(JSON.stringify(r));
      };
    });
  api._ss = ss;
  api._ctx = contexto;
  api._cache = cache;
  api._emails = emails;
  /** Faz o login completo (pede o código, lê o "e-mail" enviado e confirma). */
  api.entrar = (email) => {
    api.solicitarCodigo(email);
    const msg = emails.filter((m) => m.to === email.toLowerCase()).pop();
    if (!msg) throw new Error('nenhum código enviado para ' + email);
    cache.delete('envio:' + email.toLowerCase()); // ignora o intervalo de 1 min nos testes
    return api.confirmarCodigo(email, /(\d{6})/.exec(msg.subject)[1]).token;
  };
  api.definirConfig = (chave, valor) => {
    const aba = ss.getSheetByName('Config');
    const linha = aba._linhas.findIndex((l) => l && l[0] === chave);
    if (linha >= 0) aba._linhas[linha][1] = valor;
    else aba._linhas.push([chave, valor, '']);
    cache.delete('estadoPublico'); // na vida real o cache público expira em 10 s
  };
  return api;
}

module.exports = { carregarBackend };
