# GitHub PR StatusBar (VSCode & Antigravity IDE)

Extensão para VSCode e **Antigravity IDE** que integra com a ferramenta autenticada `gh` (GitHub CLI) na máquina do desenvolvedor.

Coloca atalhos rápidos com **1 clique** diretamente na **barra de status inferior** (a barra bem inferior da janela):
1. **One-click para abrir a página de criação de PR** da branch atual no GitHub.
2. **One-click para abrir o PR atualmente aberto** para a branch ativa (mostra inclusive o número do PR, status e título).

---

## ⚡ Instalação Rápida em Qualquer Máquina

### Opção 1: Via VSIX (1 comando)

```bash
curl -sL https://github.com/rafadepaula-olist/gh-pr-statusbar/releases/latest/download/gh-pr-statusbar-1.0.0.vsix -o /tmp/gh-pr-statusbar.vsix
code --install-extension /tmp/gh-pr-statusbar.vsix
```

Se estiver usando o **Antigravity IDE**, basta sincronizar a extensão:

```bash
mkdir -p ~/.antigravity/extensions ~/.antigravity-ide/extensions
cp -r ~/.vscode/extensions/rafadepaula.gh-pr-statusbar-1.0.0 ~/.antigravity/extensions/
cp -r ~/.vscode/extensions/rafadepaula.gh-pr-statusbar-1.0.0 ~/.antigravity-ide/extensions/
```

### Opção 2: Via Git Clone

Como o bundle `dist/extension.js` já vem compilado no repositório, você pode clonar diretamente na pasta de extensões sem precisar instalar nada:

```bash
# Para VSCode:
git clone https://github.com/rafadepaula-olist/gh-pr-statusbar ~/.vscode/extensions/rafadepaula.gh-pr-statusbar-1.0.0

# Para Antigravity IDE:
git clone https://github.com/rafadepaula-olist/gh-pr-statusbar ~/.antigravity/extensions/rafadepaula.gh-pr-statusbar-1.0.0
git clone https://github.com/rafadepaula-olist/gh-pr-statusbar ~/.antigravity-ide/extensions/rafadepaula.gh-pr-statusbar-1.0.0
```

---

## 🚀 Funcionalidades

### 1. Botão "Criar PR" (`$(git-pull-request-create) Criar PR`)
- Redireciona com 1 clique para a página de abertura do Pull Request no GitHub (`compare/<base>...<branch>?expand=1`).
- Verifica se a branch foi enviada ao repositório remoto (`push`) e oferece fazer o push seguro (`git push -u origin <branch>`) se necessário.
- Alerta caso esteja em branches principais (`master`/`main`) para evitar criação acidental.

### 2. Botão "Ver PR Atual" (`$(git-pull-request) PR #<número>` / `$(git-pull-request) Sem PR`)
- Monitora em tempo real a branch atual e busca via `gh pr view` se existe um PR aberto.
- Se houver PR: exibe o número e status (ex: `PR #21858`). Clicando nele, abre diretamente a página do PR no navegador.
- Se não houver PR: exibe `Sem PR`. Clicando nele, pesquisa novamente e oferece um botão para criar o PR imediatamente.

### 3. Reatividade e Baixo Consumo de Recursos
- Observa mudanças no Git (`.git/HEAD`) para atualizar instantaneamente ao trocar de branch no terminal ou no VSCode.
- Atualização em segundo plano configurável (polling a cada 60 segundos por padrão).
- Compilado via `esbuild` em um único arquivo compacto com zero dependências externas em tempo de execução.

---

## ⚙️ Configurações

No `settings.json` do VSCode / Antigravity IDE:

```json
{
  "ghPrStatusBar.alignment": "left",
  "ghPrStatusBar.priority": 99,
  "ghPrStatusBar.showCreatePr": true,
  "ghPrStatusBar.showCurrentPr": true,
  "ghPrStatusBar.autoRefreshInterval": 60
}
```

---

## 🛠️ Comandos Disponíveis (Command Palette - `Ctrl+Shift+P` ou `F1`)

- `GitHub PR StatusBar: Abrir Página de Criação de PR`
- `GitHub PR StatusBar: Abrir PR Atual da Branch`
- `GitHub PR StatusBar: Atualizar Status do PR`
