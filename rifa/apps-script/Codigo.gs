/**
 * Rifa — backend em Google Apps Script.
 *
 * A planilha Google é o banco de dados:
 *   Config    → parâmetros da rifa (nome, total de números, valor, prêmios, senha)
 *   Vendas    → uma linha por venda (comprador + números comprados)
 *   Números   → visão de apuração, uma linha por número (gerada automaticamente)
 *   Sorteios  → resultado de cada prêmio sorteado
 *   Auditoria → histórico de todas as operações
 *
 * Acesso:
 *   - Público (sem senha): vê números vendidos, nomes abreviados, resultados e histórico.
 *   - Administrador (SENHA da aba Config): vende, exclui e sorteia.
 *
 * Toda operação de escrita roda sob LockService, então dois vendedores
 * usando o app ao mesmo tempo nunca vendem o mesmo número.
 *
 * Código-fonte aberto para auditoria: https://github.com/ricxJr/rifa
 */

const LIMITE_NUMEROS = 10000;
const SENHA_MINIMA = 8;
const VERSAO = '1.1.0';
const URL_CODIGO_PADRAO = 'https://github.com/ricxJr/rifa';
const CHAVE_CACHE_PUBLICO = 'estadoPublico';

const ABA = {
  CONFIG: 'Config',
  VENDAS: 'Vendas',
  NUMEROS: 'Números',
  SORTEIOS: 'Sorteios',
  AUDITORIA: 'Auditoria',
};

const CABECALHOS = {
  Config: ['Chave', 'Valor', 'Descrição'],
  Vendas: ['ID', 'Data/hora', 'Comprador', 'Telefone', 'Números', 'Qtd', 'Valor (R$)', 'Observação'],
  'Números': ['Número', 'Situação', 'Comprador', 'Telefone', 'ID venda', 'Prêmio'],
  Sorteios: ['Ordem', 'Prêmio', 'Número', 'Comprador', 'Telefone', 'ID venda', 'Data/hora', 'Números concorrendo'],
  Auditoria: ['Data/hora', 'Usuário', 'Ação', 'Detalhes'],
};

const CONFIG_PADRAO = [
  ['NOME_RIFA', 'Rifa Solidária', 'Nome exibido no app'],
  ['TOTAL_NUMEROS', 200, 'Quantidade de números (de 1 até este valor)'],
  ['VALOR_NUMERO', 10, 'Valor de cada número em R$ (0 = não exibir valores)'],
  ['SENHA', '', 'Senha do administrador (mínimo 8 caracteres). Gerada automaticamente se vazia.'],
  ['URL_CODIGO', URL_CODIGO_PADRAO, 'Link público do código-fonte (auditoria)'],
  ['PREMIO_1', '1º prêmio', 'Descrição do 1º prêmio'],
  ['PREMIO_2', '2º prêmio', 'Descrição do 2º prêmio'],
  ['PREMIO_3', '3º prêmio', 'Descrição do 3º prêmio'],
  ['PREMIO_4', '4º prêmio', 'Descrição do 4º prêmio'],
  ['PREMIO_5', '5º prêmio', 'Descrição do 5º prêmio'],
];


/* ------------------------------------------------------------------ */
/* Web app e menu                                                      */
/* ------------------------------------------------------------------ */

function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Rifa')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Inclui um arquivo HTML dentro de outro (usado no template Index). */
function incluir(nome) {
  return HtmlService.createHtmlOutputFromFile(nome).getContent();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Rifa')
    .addItem('Preparar planilha', 'prepararPlanilha')
    .addItem('Atualizar aba Números', 'atualizarApuracao')
    .addToUi();
}

/** Cria/ajusta as abas e a configuração padrão. Pode ser executada várias vezes. */
function prepararPlanilha() {
  const ss = planilha_();
  PropertiesService.getScriptProperties().setProperty('PLANILHA_ID', ss.getId());
  garantirEstrutura_(ss);
  atualizarAbaNumeros_(ss);
  let msg = 'Planilha pronta. Ajuste a aba "Config" e publique o app (Implantar → Nova implantação → App da Web).';
  if (lerConfig_(ss).senha.length < SENHA_MINIMA) {
    const nova = gerarSenha_();
    definirConfig_(ss, 'SENHA', nova);
    msg += '\n\nSenha do administrador gerada: ' + nova + '\n(fica na aba Config, linha SENHA; não compartilhe a planilha.)';
  }
  limparCachePublico_();
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch (e) {
    Logger.log(msg);
  }
}

function atualizarApuracao() {
  comTrava_(() => atualizarAbaNumeros_(planilha_()));
}

/* ------------------------------------------------------------------ */
/* API chamada pelo app (google.script.run)                            */
/* ------------------------------------------------------------------ */

/**
 * Visão PÚBLICA (sem senha): números vendidos, nomes abreviados, resultados e histórico
 * do sorteio. Nunca inclui telefone, observação ou nome completo.
 * Fica em cache por alguns segundos para aguentar muitos visitantes.
 */
function obterEstadoPublico() {
  const cache = CacheService.getScriptCache();
  const emCache = cache.get(CHAVE_CACHE_PUBLICO);
  if (emCache) return JSON.parse(emCache);

  const ss = planilha_();
  garantirEstrutura_(ss);
  const publico = montarEstadoPublico_(ss);
  try {
    cache.put(CHAVE_CACHE_PUBLICO, JSON.stringify(publico), 10);
  } catch (e) {
    // Cache é só otimização.
  }
  return publico;
}

/** Login do administrador: valida a senha e devolve o estado completo. */
function entrarAdmin(senha) {
  return obterEstado(senha);
}

function obterEstado(senha) {
  const ss = planilha_();
  garantirEstrutura_(ss);
  validarSenha_(ss, senha);
  return montarEstado_(ss);
}

/**
 * @param {string} senha
 * @param {{comprador:string, telefone?:string, observacao?:string, numeros:Array<number|string>}} dados
 */
function registrarVenda(senha, dados) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    validarSenha_(ss, senha);
    dados = dados || {};

    const cfg = lerConfig_(ss);
    const comprador = limparTexto_(dados.comprador, 80);
    const telefone = limparTexto_(dados.telefone, 30);
    const observacao = limparTexto_(dados.observacao, 200);
    if (!comprador) throw new Error('Informe o nome do comprador.');

    const numeros = normalizarNumeros_(dados.numeros, cfg.totalNumeros);
    if (!numeros.length) throw new Error('Selecione ao menos um número.');

    if (lerSorteios_(ss).length) {
      throw new Error('Vendas encerradas: o sorteio já começou.');
    }

    const donos = mapaDonos_(lerVendas_(ss));
    const conflitos = numeros.filter((n) => donos[n]);
    if (conflitos.length) {
      const lista = conflitos.map((n) => n + ' (' + donos[n].comprador + ')').join(', ');
      throw new Error('Número(s) já vendido(s): ' + lista + '.');
    }

    const id = Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();
    const aba = ss.getSheetByName(ABA.VENDAS);
    const linha = aba.getLastRow() + 1;
    aba.getRange(linha, 1, 1, CABECALHOS.Vendas.length).setValues([[
      id,
      new Date(),
      protegerCelula_(comprador),
      protegerCelula_(telefone),
      numeros.join(', '),
      numeros.length,
      numeros.length * cfg.valorNumero,
      protegerCelula_(observacao),
    ]]);

    atualizarAbaNumeros_(ss);
    auditar_(ss, 'VENDA', id + ' — ' + comprador + ' — ' + numeros.join(', '));
    return montarEstado_(ss);
  });
}

function excluirVenda(senha, id) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    validarSenha_(ss, senha);

    if (lerSorteios_(ss).length) {
      throw new Error('Não é possível excluir vendas depois que o sorteio começou.');
    }
    const venda = lerVendas_(ss).find((v) => v.id === String(id));
    if (!venda) throw new Error('Venda não encontrada. Atualize a tela.');

    ss.getSheetByName(ABA.VENDAS).deleteRow(venda.linha);
    atualizarAbaNumeros_(ss);
    auditar_(ss, 'EXCLUSÃO', venda.id + ' — ' + venda.comprador + ' — ' + venda.numeros.join(', '));
    return montarEstado_(ss);
  });
}

/**
 * Sorteia o próximo prêmio entre os números VENDIDOS que ainda não foram sorteados.
 * Usa fonte criptográfica (UUID v4 → SecureRandom) com amostragem por rejeição,
 * garantindo a mesma probabilidade para todos os números concorrentes.
 */
function sortear(senha) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    validarSenha_(ss, senha);

    const cfg = lerConfig_(ss);
    const sorteios = lerSorteios_(ss);
    if (sorteios.length >= cfg.premios.length) {
      throw new Error('Todos os prêmios já foram sorteados.');
    }

    const jaSorteados = {};
    sorteios.forEach((s) => { jaSorteados[s.numero] = true; });

    const concorrentes = [];
    lerVendas_(ss).forEach((v) => {
      v.numeros.forEach((n) => {
        if (n <= cfg.totalNumeros && !jaSorteados[n]) concorrentes.push({ numero: n, venda: v });
      });
    });
    if (!concorrentes.length) {
      throw new Error('Não há números vendidos disponíveis para o sorteio.');
    }
    concorrentes.sort((a, b) => a.numero - b.numero);

    const escolhido = concorrentes[inteiroAleatorio_(concorrentes.length)];
    const ordem = sorteios.length + 1;
    const premio = cfg.premios[ordem - 1];
    const agora = new Date();

    const aba = ss.getSheetByName(ABA.SORTEIOS);
    aba.getRange(aba.getLastRow() + 1, 1, 1, CABECALHOS.Sorteios.length).setValues([[
      ordem,
      protegerCelula_(premio),
      escolhido.numero,
      protegerCelula_(escolhido.venda.comprador),
      protegerCelula_(escolhido.venda.telefone),
      escolhido.venda.id,
      agora,
      concorrentes.length,
    ]]);

    atualizarAbaNumeros_(ss);
    auditar_(ss, 'SORTEIO', ordem + 'º prêmio (' + premio + ') → nº ' + escolhido.numero +
      ' entre ' + concorrentes.length + ' números');

    return {
      resultado: {
        ordem: ordem,
        premio: premio,
        numero: escolhido.numero,
        comprador: escolhido.venda.comprador,
        telefone: escolhido.venda.telefone,
        concorrentes: concorrentes.length,
      },
      estado: montarEstado_(ss),
    };
  });
}

/** Apaga os resultados dos sorteios (fica registrado na Auditoria). */
function reiniciarSorteios(senha) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    validarSenha_(ss, senha);

    const sorteios = lerSorteios_(ss);
    if (sorteios.length) {
      const aba = ss.getSheetByName(ABA.SORTEIOS);
      aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.Sorteios.length).clearContent();
      auditar_(ss, 'REINÍCIO DOS SORTEIOS', sorteios.map((s) => s.premio + ': nº ' + s.numero).join(' | '));
    }
    atualizarAbaNumeros_(ss);
    return montarEstado_(ss);
  });
}

/* ------------------------------------------------------------------ */
/* Leitura                                                             */
/* ------------------------------------------------------------------ */

function montarEstado_(ss) {
  const cfg = lerConfig_(ss);
  return {
    config: {
      nome: cfg.nome,
      totalNumeros: cfg.totalNumeros,
      valorNumero: cfg.valorNumero,
      premios: cfg.premios,
      urlCodigo: cfg.urlCodigo,
      versao: VERSAO,
    },
    admin: true,
    historico: lerHistoricoPublico_(ss),
    vendas: lerVendas_(ss).map((v) => ({
      id: v.id,
      dataHora: v.dataHora,
      comprador: v.comprador,
      telefone: v.telefone,
      observacao: v.observacao,
      numeros: v.numeros,
    })),
    sorteios: lerSorteios_(ss),
    atualizadoEm: new Date().toISOString(),
  };
}

function montarEstadoPublico_(ss) {
  const cfg = lerConfig_(ss);
  return {
    config: {
      nome: cfg.nome,
      totalNumeros: cfg.totalNumeros,
      valorNumero: cfg.valorNumero,
      premios: cfg.premios,
      urlCodigo: cfg.urlCodigo,
      versao: VERSAO,
    },
    admin: false,
    historico: lerHistoricoPublico_(ss),
    vendas: lerVendas_(ss).map((v) => ({
      id: v.id,
      dataHora: v.dataHora,
      comprador: abreviarNome_(v.comprador),
      telefone: '',
      observacao: '',
      numeros: v.numeros,
    })),
    sorteios: lerSorteios_(ss).map((s) => ({
      ordem: s.ordem,
      premio: s.premio,
      numero: s.numero,
      comprador: abreviarNome_(s.comprador),
      telefone: '',
      idVenda: s.idVenda,
      dataHora: s.dataHora,
      concorrentes: s.concorrentes,
    })),
    atualizadoEm: new Date().toISOString(),
  };
}

/** Eventos de sorteio e reinício (sem dados pessoais) para transparência. */
function lerHistoricoPublico_(ss) {
  return linhasDados_(ss.getSheetByName(ABA.AUDITORIA), 4)
    .filter((l) => l[2] === 'SORTEIO' || l[2] === 'REINÍCIO DOS SORTEIOS')
    .map((l) => ({ dataHora: paraIso_(l[0]), acao: String(l[2]), detalhes: textoCelula_(l[3]) }));
}

/** "Maria da Silva" → "Maria S." */
function abreviarNome_(nome) {
  const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
  if (partes.length <= 1) return partes[0] || '';
  const ultimo = partes[partes.length - 1];
  return partes[0] + ' ' + ultimo.charAt(0).toUpperCase() + '.';
}

function lerConfig_(ss) {
  const valores = linhasDados_(ss.getSheetByName(ABA.CONFIG), 2);
  const mapa = {};
  valores.forEach((l) => {
    const chave = String(l[0]).trim().toUpperCase();
    if (chave) mapa[chave] = l[1];
  });

  const total = parseInt(mapa.TOTAL_NUMEROS, 10);
  const valor = parseFloat(String(mapa.VALOR_NUMERO === undefined ? 0 : mapa.VALOR_NUMERO).replace(',', '.'));

  const premios = Object.keys(mapa)
    .map((k) => ({ k: k, m: /^PREMIO_(\d+)$/.exec(k) }))
    .filter((x) => x.m && String(mapa[x.k]).trim() !== '')
    .sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
    .map((x) => String(mapa[x.k]).trim());

  return {
    nome: String(mapa.NOME_RIFA || 'Rifa').trim(),
    totalNumeros: total >= 1 && total <= LIMITE_NUMEROS ? total : 200,
    valorNumero: isFinite(valor) && valor > 0 ? Math.round(valor * 100) / 100 : 0,
    senha: String(mapa.SENHA === undefined ? '' : mapa.SENHA).trim(),
    urlCodigo: /^https:\/\//.test(String(mapa.URL_CODIGO || '')) ? String(mapa.URL_CODIGO).trim() : URL_CODIGO_PADRAO,
    premios: premios.length ? premios : ['Prêmio único'],
  };
}

function lerVendas_(ss) {
  return linhasDados_(ss.getSheetByName(ABA.VENDAS), CABECALHOS.Vendas.length)
    .map((l, i) => ({
      linha: i + 2,
      id: String(l[0]).trim(),
      dataHora: paraIso_(l[1]),
      comprador: textoCelula_(l[2]),
      telefone: textoCelula_(l[3]),
      numeros: extrairNumeros_(l[4]),
      observacao: textoCelula_(l[7]),
    }))
    .filter((v) => v.id);
}

function lerSorteios_(ss) {
  return linhasDados_(ss.getSheetByName(ABA.SORTEIOS), CABECALHOS.Sorteios.length)
    .filter((l) => String(l[0]).trim() !== '' && String(l[2]).trim() !== '')
    .map((l) => ({
      ordem: Number(l[0]),
      premio: textoCelula_(l[1]),
      numero: Number(l[2]),
      comprador: textoCelula_(l[3]),
      telefone: textoCelula_(l[4]),
      idVenda: String(l[5]),
      dataHora: paraIso_(l[6]),
      concorrentes: Number(l[7]),
    }))
    .sort((a, b) => a.ordem - b.ordem);
}

function linhasDados_(aba, colunas) {
  const ultima = aba.getLastRow();
  if (ultima < 2) return [];
  return aba.getRange(2, 1, ultima - 1, colunas).getValues();
}

function mapaDonos_(vendas) {
  const donos = {};
  vendas.forEach((v) => v.numeros.forEach((n) => { donos[n] = v; }));
  return donos;
}

/* ------------------------------------------------------------------ */
/* Escrita / estrutura                                                 */
/* ------------------------------------------------------------------ */

function garantirEstrutura_(ss) {
  Object.keys(CABECALHOS).forEach((nome) => {
    let aba = ss.getSheetByName(nome);
    if (!aba) {
      aba = ss.insertSheet(nome);
      const cab = CABECALHOS[nome];
      aba.getRange(1, 1, 1, cab.length).setValues([cab])
        .setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff');
      aba.setFrozenRows(1);
      if (nome === ABA.VENDAS) {
        aba.getRange('C:E').setNumberFormat('@');
        aba.getRange('B:B').setNumberFormat('dd/MM/yyyy HH:mm');
        aba.getRange('G:G').setNumberFormat('R$ #,##0.00');
      }
      if (nome === ABA.SORTEIOS) aba.getRange('G:G').setNumberFormat('dd/MM/yyyy HH:mm:ss');
      if (nome === ABA.AUDITORIA) aba.getRange('A:A').setNumberFormat('dd/MM/yyyy HH:mm:ss');
      if (nome === ABA.CONFIG) {
        aba.getRange(2, 1, CONFIG_PADRAO.length, 3).setValues(CONFIG_PADRAO);
      }
    }
  });
}

function definirConfig_(ss, chave, valor) {
  const aba = ss.getSheetByName(ABA.CONFIG);
  const linhas = linhasDados_(aba, 1);
  const i = linhas.findIndex((l) => String(l[0]).trim().toUpperCase() === chave);
  const linha = i >= 0 ? i + 2 : aba.getLastRow() + 1;
  aba.getRange(linha, 1, 1, 2).setValues([[chave, valor]]);
}

function limparCachePublico_() {
  try {
    CacheService.getScriptCache().remove(CHAVE_CACHE_PUBLICO);
  } catch (e) {
    // ignora
  }
}

/** Reescreve a aba "Números" (uma linha por número) para facilitar a apuração. */
function atualizarAbaNumeros_(ss) {
  const cfg = lerConfig_(ss);
  const donos = mapaDonos_(lerVendas_(ss));
  const premios = {};
  lerSorteios_(ss).forEach((s) => { premios[s.numero] = s.premio; });

  const linhas = [];
  for (let n = 1; n <= cfg.totalNumeros; n++) {
    const v = donos[n];
    linhas.push([
      n,
      premios[n] ? 'Sorteado' : (v ? 'Vendido' : 'Disponível'),
      v ? protegerCelula_(v.comprador) : '',
      v ? protegerCelula_(v.telefone) : '',
      v ? v.id : '',
      premios[n] ? protegerCelula_(premios[n]) : '',
    ]);
  }

  const aba = ss.getSheetByName(ABA.NUMEROS);
  const ultima = aba.getLastRow();
  if (ultima > 1) aba.getRange(2, 1, ultima - 1, CABECALHOS['Números'].length).clearContent();
  aba.getRange(2, 1, linhas.length, CABECALHOS['Números'].length).setValues(linhas);
}

function auditar_(ss, acao, detalhes) {
  let usuario = '';
  try {
    usuario = Session.getActiveUser().getEmail();
  } catch (e) {
    usuario = '';
  }
  const aba = ss.getSheetByName(ABA.AUDITORIA);
  aba.getRange(aba.getLastRow() + 1, 1, 1, 4)
    .setValues([[new Date(), usuario || '(app)', acao, protegerCelula_(detalhes)]]);
}

/* ------------------------------------------------------------------ */
/* Utilitários                                                         */
/* ------------------------------------------------------------------ */

function planilha_() {
  const ativa = SpreadsheetApp.getActiveSpreadsheet();
  if (ativa) return ativa;
  const id = PropertiesService.getScriptProperties().getProperty('PLANILHA_ID');
  if (!id) throw new Error('Planilha não encontrada. Rode "Preparar planilha" no editor do Apps Script.');
  return SpreadsheetApp.openById(id);
}

function comTrava_(fn) {
  const trava = LockService.getScriptLock();
  if (!trava.tryLock(20000)) {
    throw new Error('Sistema ocupado por outro usuário. Tente novamente em alguns segundos.');
  }
  try {
    const resultado = fn();
    SpreadsheetApp.flush();
    limparCachePublico_();
    return resultado;
  } finally {
    trava.releaseLock();
  }
}

/**
 * Toda operação de administrador exige a senha da aba Config.
 * Sem senha configurada (ou curta demais), a administração fica desligada.
 */
function validarSenha_(ss, senha) {
  const esperada = lerConfig_(ss).senha;
  if (esperada.length < SENHA_MINIMA) {
    throw new Error('Administração desativada: defina na aba Config uma SENHA com pelo menos ' +
      SENHA_MINIMA + ' caracteres.');
  }
  if (!iguaisTempoConstante_(String(senha || '').trim(), esperada)) {
    Utilities.sleep(1500); // atrasa tentativas de adivinhação
    throw new Error('SENHA_INVALIDA');
  }
}

function iguaisTempoConstante_(a, b) {
  let dif = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    dif |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return dif === 0;
}

/** Senha aleatória de 12 caracteres sem símbolos ambíguos. */
function gerarSenha_() {
  const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 12; i++) s += alfabeto.charAt(inteiroAleatorio_(alfabeto.length));
  return s;
}

/**
 * Inteiro uniforme em [0, max) usando 48 bits aleatórios de um UUID v4
 * (java.util.UUID.randomUUID → SecureRandom) e amostragem por rejeição,
 * eliminando o viés do operador módulo.
 */
function inteiroAleatorio_(max) {
  if (!(max >= 1) || max > 1e9) throw new Error('Intervalo inválido para sorteio.');
  const ESPACO = 281474976710656; // 2^48
  const limite = ESPACO - (ESPACO % max);
  for (let tentativa = 0; tentativa < 1000; tentativa++) {
    // Os 12 primeiros dígitos hexadecimais do UUID v4 são todos aleatórios.
    const r = parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 12), 16);
    if (r < limite) return r % max;
  }
  throw new Error('Falha ao gerar número aleatório.');
}

/** Aceita array de números/strings; valida faixa e remove duplicados. */
function normalizarNumeros_(entrada, total) {
  if (!Array.isArray(entrada)) throw new Error('Lista de números inválida.');
  if (entrada.length > total) throw new Error('Quantidade de números inválida.');
  const vistos = {};
  const saida = [];
  entrada.forEach((item) => {
    const texto = String(item).trim();
    if (!/^\d+$/.test(texto)) throw new Error('Número inválido: "' + texto + '".');
    const n = Number(texto);
    if (n < 1 || n > total) throw new Error('Número fora da faixa (1 a ' + total + '): ' + n + '.');
    if (!vistos[n]) {
      vistos[n] = true;
      saida.push(n);
    }
  });
  return saida.sort((a, b) => a - b);
}

function extrairNumeros_(valor) {
  return String(valor === null || valor === undefined ? '' : valor)
    .split(/[^0-9]+/)
    .filter((p) => p !== '')
    .map(Number)
    .filter((n) => n >= 1);
}

function limparTexto_(valor, max) {
  return String(valor === null || valor === undefined ? '' : valor)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Evita que texto digitado vire fórmula na planilha. */
function protegerCelula_(texto) {
  const t = String(texto === null || texto === undefined ? '' : texto);
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}

function textoCelula_(valor) {
  const t = String(valor === null || valor === undefined ? '' : valor).trim();
  return t.charAt(0) === "'" ? t.slice(1) : t;
}

function paraIso_(valor) {
  if (valor instanceof Date) return valor.toISOString();
  return valor ? String(valor) : '';
}
