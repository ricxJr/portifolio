# Rifa com sorteio auditável

[![Testes](https://github.com/ricxJr/rifa/actions/workflows/testes.yml/badge.svg)](https://github.com/ricxJr/rifa/actions/workflows/testes.yml)

App web de rifa (números de 1 a 200 por padrão, 5 prêmios). Os dados ficam numa planilha Google, e todo o código está aqui para qualquer pessoa conferir.

- **Público (sem login):** mapa dos números vendidos, nomes abreviados ("Maria S."), resultados ao vivo e histórico do sorteio. Telefones e observações **nunca** aparecem.
- **Administrador (senha):** cadastrar vendas, excluir vendas, sortear e reiniciar.

## Como auditar

| O que verificar | Onde |
|---|---|
| Só números **vendidos** concorrem; número sorteado não concorre de novo | `apps-script/Codigo.gs` → `sortear` |
| Aleatoriedade criptográfica, sem viés (todos com a mesma chance) | `Codigo.gs` → `inteiroAleatorio_` |
| Depois do 1º sorteio ninguém vende nem exclui números | `registrarVenda`, `excluirVenda` |
| Um número não pode ser vendido duas vezes, nem com dois vendedores ao mesmo tempo | `registrarVenda` + `comTrava_` (LockService) |
| Todo sorteio e todo reinício ficam no histórico público | `auditar_`, `lerHistoricoPublico_` |
| O que o público recebe (sem telefone, sem sobrenome) | `montarEstadoPublico_` |
| Escrita só com senha de administrador | `validarSenha_` |

**Sorteio:** a lista de concorrentes é formada pelos números vendidos e ainda não sorteados, em ordem crescente. O índice é escolhido com 48 bits de `Utilities.getUuid()` (UUID v4, gerado por `java.util.UUID.randomUUID()` → `SecureRandom`) e **amostragem por rejeição**, que elimina o viés do operador módulo. A animação na tela é só visual: o número já vem definido pelo servidor.

**Testes automatizados** (rodam no GitHub Actions a cada alteração, resultado público no selo acima):

- `testes/servidor.test.js`: roda o `Codigo.gs` real sobre uma simulação dos serviços do Google: vendas, conflitos, validações, senha, visão pública sem dados pessoais, 5 sorteios, bloqueios, auditoria e teste estatístico (qui-quadrado) de uniformidade.
- `testes/ui.test.js`: teste ponta a ponta no navegador (Playwright) com a interface real, nos modos público e administrador, incluindo celular.

```
npm ci
npx playwright install chromium
npm test
```

**Limite honesto:** o Google não permite ao público ver o código que está rodando dentro do Apps Script. O app mostra a versão em uso (aba Auditoria e rodapé), que deve corresponder a uma versão deste repositório. Para uma conferência extra, o organizador pode compartilhar o projeto do Apps Script como "leitor" com quem quiser auditar.

## Arquitetura

```
Navegador (Index / Estilos / App .html)
        │  google.script.run
        ▼
Apps Script (Codigo.gs) ── LockService · CacheService (visão pública, 10 s)
        │
        ▼
Planilha Google (privada)
  Config     nome, total de números, valor, senha, prêmios, link do código
  Vendas     1 linha por venda
  Números    1 linha por número (gerada automaticamente, para apuração)
  Sorteios   resultado de cada prêmio
  Auditoria  histórico de vendas, exclusões, sorteios e reinícios
```

## Publicação (organizador, ≈5 min)

1. Crie uma planilha nova no Google Sheets (ela continua **privada**).
2. **Extensões → Apps Script**. No editor:
   - Renomeie `Código.gs` para `Codigo` e cole `apps-script/Codigo.gs`.
   - Crie os arquivos HTML `Index`, `Estilos` e `App` (botão **+ → HTML**) e cole cada conteúdo.
   - Em **Configurações do projeto**, marque "Mostrar arquivo de manifesto appsscript.json" e cole `apps-script/appsscript.json`.
3. Selecione a função `prepararPlanilha` e clique em **Executar** (autorize). As abas são criadas e uma **senha de administrador** é gerada na aba **Config** (linha `SENHA`; também aparece no registro de execução).
4. Na aba **Config**, ajuste `NOME_RIFA`, `TOTAL_NUMEROS`, `VALOR_NUMERO` e `PREMIO_1`…`PREMIO_5`. Se trocar a senha, use pelo menos 8 caracteres.
5. **Implantar → Nova implantação → App da Web**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**
6. Divulgue a URL gerada. Visitantes veem a rifa; para administrar, clique em **🔒 Admin** e digite a senha.

> Não compartilhe a planilha: ela contém a senha e os telefones. Só o app é público.

Alternativa com [clasp](https://github.com/google/clasp): `clasp create --type sheets --rootDir apps-script` e `clasp push`.

Para atualizar o código depois: **Implantar → Gerenciar implantações → Editar → Nova versão** (a URL continua a mesma).

## Licença

MIT
