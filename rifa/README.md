# Rifa — Google Sheets + Apps Script

App web de rifa (números 1–200 por padrão) com três abas: **Cadastrar**, **Conferir** e **Sorteio** (5 prêmios). Os dados ficam numa planilha Google.

## Arquitetura

```
Navegador (Index/Estilos/App.html)
        │  google.script.run
        ▼
Apps Script (Codigo.gs)  ── LockService (sem venda duplicada)
        │
        ▼
Planilha Google
  Config     parâmetros: nome, total de números, valor, senha, prêmios
  Vendas     1 linha por venda (comprador, telefone, números, qtd, valor)
  Números    1 linha por número (gerada automaticamente, para apuração)
  Sorteios   resultado de cada prêmio
  Auditoria  histórico de vendas, exclusões, sorteios e reinícios
```

## Regras

- Um número só pode ser vendido uma vez (validação no servidor, sob trava).
- O sorteio usa **somente números vendidos**; um número já sorteado não concorre de novo (a mesma pessoa pode ganhar mais de um prêmio se comprou mais de um número).
- Aleatoriedade: no servidor, com `Utilities.getUuid()` (UUID v4 → `SecureRandom`) e amostragem por rejeição (sem viés de módulo). A animação na tela é só visual.
- Ao começar o sorteio, vendas e exclusões são bloqueadas.
- "Reiniciar sorteios" exige digitar `REINICIAR` e fica registrado na Auditoria.
- Textos que começam com `=`, `+`, `-`, `@` são gravados como texto (sem virar fórmula).

## Instalação (≈5 min)

1. Crie uma planilha nova no Google Sheets.
2. **Extensões → Apps Script**. No editor:
   - Renomeie `Código.gs` para `Codigo` e cole o conteúdo de `apps-script/Codigo.gs`.
   - Crie os arquivos HTML `Index`, `Estilos` e `App` (botão **+ → HTML**) e cole cada conteúdo.
   - Em **Configurações do projeto**, marque "Mostrar arquivo appsscript.json" e cole `apps-script/appsscript.json`.
3. Selecione a função `prepararPlanilha` e clique em **Executar** (autorize o acesso). As abas são criadas.
4. Ajuste a aba **Config**: `NOME_RIFA`, `TOTAL_NUMEROS`, `VALOR_NUMERO`, `PREMIO_1`…`PREMIO_5` e, recomendado, `SENHA`.
5. **Implantar → Nova implantação → App da Web**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa com Conta do Google** (ou só seu domínio)
6. Abra a URL gerada (funciona no celular). Compartilhe com os vendedores junto com a senha.

> Com "Executar como: Eu", quem tiver o link consegue usar o app; por isso defina `SENHA` na aba Config. A planilha continua privada.

Alternativa com [clasp](https://github.com/google/clasp): `clasp create --type sheets --rootDir apps-script` e `clasp push`.

Depois de alterar o código, publique em **Implantar → Gerenciar implantações → Editar → Nova versão**.

## Testes

```
cd rifa
npm test
```

- `testes/servidor.test.js`: roda o `Codigo.gs` real sobre uma simulação dos serviços do Google (vendas, conflitos, validações, senha, 5 sorteios, bloqueios, auditoria, uniformidade estatística do sorteio).
- `testes/ui.test.js`: teste ponta a ponta no Chromium (Playwright) com a interface real ligada ao backend simulado, incluindo layout no celular.
