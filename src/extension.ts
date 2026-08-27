import * as vscode from 'vscode';
import { exec } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

interface PullRequestInfo {
  url: string;
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED' | string;
  title: string;
}

interface RepoInfo {
  name: string;
  owner: {
    login: string;
  };
  defaultBranchRef?: {
    name: string;
  };
}

export class GhPrStatusBarManager implements vscode.Disposable {
  private createPrItem: vscode.StatusBarItem;
  private viewPrItem: vscode.StatusBarItem;
  private disposables: vscode.Disposable[] = [];
  private refreshTimer: NodeJS.Timeout | null = null;
  private isRefreshing = false;
  private cachedPr: PullRequestInfo | null = null;
  private currentBranch: string | null = null;
  private currentRepoPath: string | null = null;
  private outputChannel: vscode.OutputChannel;

  constructor(private context: vscode.ExtensionContext) {
    this.outputChannel = vscode.window.createOutputChannel('GitHub PR StatusBar');
    this.disposables.push(this.outputChannel);

    const config = this.getConfig();
    const alignment = config.alignment === 'right'
      ? vscode.StatusBarAlignment.Right
      : vscode.StatusBarAlignment.Left;
    const basePriority = config.priority;

    // Barra bem inferior lá embaixo:
    // View PR item: prioridade mais alta (99)
    // Create PR item: prioridade seguinte (98)
    this.viewPrItem = vscode.window.createStatusBarItem(alignment, basePriority);
    this.viewPrItem.command = 'gh-pr-statusbar.openCurrentPr';
    this.viewPrItem.name = 'GitHub PR StatusBar: Ver PR';

    this.createPrItem = vscode.window.createStatusBarItem(alignment, basePriority - 1);
    this.createPrItem.command = 'gh-pr-statusbar.openCreatePr';
    this.createPrItem.name = 'GitHub PR StatusBar: Criar PR';

    this.disposables.push(this.viewPrItem, this.createPrItem);

    this.setupListeners();
    this.setupAutoRefresh();
    this.refresh();
  }

  private getConfig() {
    const config = vscode.workspace.getConfiguration('ghPrStatusBar');
    const tinyGhConfig = vscode.workspace.getConfiguration('tinyGh');

    return {
      alignment: config.get<string>('alignment') || tinyGhConfig.get<string>('alignment', 'left'),
      priority: config.get<number>('priority') ?? tinyGhConfig.get<number>('priority', 99),
      showCreatePr: config.get<boolean>('showCreatePr') ?? tinyGhConfig.get<boolean>('showCreatePr', true),
      showCurrentPr: config.get<boolean>('showCurrentPr') ?? tinyGhConfig.get<boolean>('showCurrentPr', true),
      autoRefreshInterval: config.get<number>('autoRefreshInterval') ?? tinyGhConfig.get<number>('autoRefreshInterval', 60)
    };
  }

  private setupListeners(): void {
    // Escuta troca de arquivo ativo (para casos multi-root workspace)
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor(() => {
        this.debouncedRefresh(200);
      })
    );

    // Escuta alteração nos diretórios do workspace
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.debouncedRefresh(200);
      })
    );

    // Escuta alterações na configuração
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('ghPrStatusBar') || e.affectsConfiguration('tinyGh')) {
          this.setupAutoRefresh();
          this.refresh();
        }
      })
    );

    // Observa mudanças em .git/HEAD para detectar troca de branch instantaneamente
    const watcher = vscode.workspace.createFileSystemWatcher('**/.git/HEAD');
    watcher.onDidChange(() => this.debouncedRefresh(400));
    watcher.onDidCreate(() => this.debouncedRefresh(400));
    this.disposables.push(watcher);

    // Integração adicional com a API nativa do Git do VSCode se disponível
    this.initGitExtensionIntegration();
  }

  private async initGitExtensionIntegration(): Promise<void> {
    try {
      const gitExtension = vscode.extensions.getExtension('vscode.git');
      if (gitExtension) {
        const git = gitExtension.isActive
          ? gitExtension.exports.getAPI(1)
          : (await gitExtension.activate())?.getAPI(1);

        if (git && git.repositories) {
          for (const repo of git.repositories) {
            this.disposables.push(
              repo.state.onDidChange(() => {
                this.debouncedRefresh(500);
              })
            );
          }

          this.disposables.push(
            git.onDidOpenRepository((repo: any) => {
              this.disposables.push(
                repo.state.onDidChange(() => {
                  this.debouncedRefresh(500);
                })
              );
              this.debouncedRefresh(200);
            })
          );
        }
      }
    } catch (err) {
      this.log(`Aviso ao conectar na extensão vscode.git: ${err}`);
    }
  }

  private setupAutoRefresh(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }

    const config = this.getConfig();
    if (config.autoRefreshInterval > 0) {
      this.refreshTimer = setInterval(() => {
        this.refresh();
      }, config.autoRefreshInterval * 1000);
    }
  }

  private debounceTimeout: NodeJS.Timeout | null = null;
  private debouncedRefresh(delayMs = 300): void {
    if (this.debounceTimeout) {
      clearTimeout(this.debounceTimeout);
    }
    this.debounceTimeout = setTimeout(() => {
      this.refresh();
    }, delayMs);
  }

  private log(message: string): void {
    const timestamp = new Date().toLocaleTimeString();
    this.outputChannel.appendLine(`[${timestamp}] ${message}`);
  }

  /**
   * Identifica o diretório raiz do repositório Git vinculado ao arquivo ou workspace atual.
   */
  public async getRepoRoot(): Promise<string | null> {
    // 1. Tentar pasta do arquivo ativo
    const activeEditor = vscode.window.activeTextEditor;
    if (activeEditor && activeEditor.document && activeEditor.document.uri.scheme === 'file') {
      const docFolder = path.dirname(activeEditor.document.uri.fsPath);
      const root = await this.findGitRootFrom(docFolder);
      if (root) return root;
    }

    // 2. Tentar pastas do workspace
    const folders = vscode.workspace.workspaceFolders;
    if (folders && folders.length > 0) {
      for (const folder of folders) {
        if (folder.uri.scheme === 'file') {
          const root = await this.findGitRootFrom(folder.uri.fsPath);
          if (root) return root;
        }
      }
    }

    return null;
  }

  private async findGitRootFrom(startPath: string): Promise<string | null> {
    try {
      const { stdout } = await this.runCommand('git rev-parse --show-toplevel', startPath);
      const gitPath = stdout.trim();
      return gitPath.length > 0 ? gitPath : null;
    } catch {
      let current = startPath;
      while (current !== path.dirname(current)) {
        if (fs.existsSync(path.join(current, '.git'))) {
          return current;
        }
        current = path.dirname(current);
      }
      return null;
    }
  }

  /**
   * Obtém a branch atual do repositório.
   */
  public async getCurrentBranch(repoPath: string): Promise<string | null> {
    try {
      const { stdout } = await this.runCommand('git rev-parse --abbrev-ref HEAD', repoPath);
      const branch = stdout.trim();
      return branch && branch !== 'HEAD' ? branch : null;
    } catch (err) {
      this.log(`Erro ao obter branch: ${err}`);
      return null;
    }
  }

  /**
   * Executa comandos shell no diretório informado.
   */
  private runCommand(
    cmd: string,
    cwd: string,
    extraEnv: Record<string, string> = {}
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      exec(
        cmd,
        {
          cwd,
          env: {
            ...process.env,
            ...extraEnv
          },
          timeout: 25000
        },
        (error, stdout, stderr) => {
          if (error) {
            reject({ error, stdout, stderr });
          } else {
            resolve({ stdout, stderr });
          }
        }
      );
    });
  }

  /**
   * Consulta os dados do PR aberto para a branch atual usando o gh CLI.
   */
  public async fetchCurrentPr(repoPath: string): Promise<PullRequestInfo | null> {
    try {
      const { stdout } = await this.runCommand(
        'gh pr view --json url,number,state,title',
        repoPath
      );
      const data = JSON.parse(stdout.trim()) as PullRequestInfo;
      return data && data.url ? data : null;
    } catch (err: any) {
      this.log(`Busca de PR atual via 'gh pr view': ${err?.stderr?.trim() || err?.message || 'Nenhum'}`);
      return null;
    }
  }

  /**
   * Atualiza a barra de status inferior.
   */
  public async refresh(): Promise<void> {
    if (this.isRefreshing) return;
    this.isRefreshing = true;

    try {
      const repoRoot = await this.getRepoRoot();
      if (!repoRoot) {
        this.viewPrItem.hide();
        this.createPrItem.hide();
        this.cachedPr = null;
        this.currentBranch = null;
        this.currentRepoPath = null;
        return;
      }

      this.currentRepoPath = repoRoot;
      const branch = await this.getCurrentBranch(repoRoot);
      this.currentBranch = branch;

      if (!branch) {
        this.viewPrItem.text = '$(git-pull-request) HEAD Detached';
        this.viewPrItem.tooltip = 'Repositório em estado HEAD desanexado';
        this.viewPrItem.show();
        this.createPrItem.hide();
        return;
      }

      const config = this.getConfig();

      // Buscar PR atual
      const pr = await this.fetchCurrentPr(repoRoot);
      this.cachedPr = pr;

      // Configurar Botão "Ver PR Atual"
      if (config.showCurrentPr) {
        if (pr) {
          const icon = pr.state === 'MERGED'
            ? '$(git-merge)'
            : pr.state === 'CLOSED'
            ? '$(git-pull-request-closed)'
            : '$(git-pull-request)';

          this.viewPrItem.text = `${icon} PR #${pr.number}`;
          this.viewPrItem.tooltip = new vscode.MarkdownString(
            `**GitHub PR #${pr.number}**\n\n` +
            `* **Título:** ${pr.title}\n` +
            `* **Status:** ${pr.state}\n` +
            `* **Branch:** \`${branch}\`\n\n` +
            `Clique para abrir a página do PR no GitHub`
          );
          this.viewPrItem.backgroundColor = undefined;
        } else {
          this.viewPrItem.text = '$(git-pull-request) Sem PR';
          this.viewPrItem.tooltip = new vscode.MarkdownString(
            `**GitHub PR StatusBar**\n\n` +
            `Nenhum Pull Request aberto para a branch \`${branch}\`.\n\n` +
            `Clique para verificar novamente ou abrir um novo PR.`
          );
          this.viewPrItem.backgroundColor = undefined;
        }
        this.viewPrItem.show();
      } else {
        this.viewPrItem.hide();
      }

      // Configurar Botão "Criar PR"
      if (config.showCreatePr) {
        this.createPrItem.text = '$(git-pull-request-create) Criar PR';
        this.createPrItem.tooltip = new vscode.MarkdownString(
          `**GitHub PR StatusBar: Abrir página de criação de PR**\n\n` +
          `* **Branch de origem:** \`${branch}\`\n\n` +
          `Clique para redirecionar em 1 clique para a página de abertura do Pull Request`
        );
        this.createPrItem.show();
      } else {
        this.createPrItem.hide();
      }
    } catch (error: any) {
      this.log(`Erro no refresh: ${error?.message || error}`);
    } finally {
      this.isRefreshing = false;
    }
  }

  /**
   * One-click: Redireciona para a página do PR aberto atualmente para a branch atual.
   */
  public async openCurrentPr(): Promise<void> {
    const repoRoot = this.currentRepoPath || await this.getRepoRoot();
    if (!repoRoot) {
      vscode.window.showWarningMessage('Nenhum repositório Git vinculado ao projeto aberto foi encontrado.');
      return;
    }

    const branch = this.currentBranch || await this.getCurrentBranch(repoRoot);

    if (this.cachedPr && this.cachedPr.url) {
      await vscode.env.openExternal(vscode.Uri.parse(this.cachedPr.url));
      return;
    }

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Buscando PR aberto para a branch '${branch || 'atual'}'...`,
        cancellable: false
      },
      async () => {
        const pr = await this.fetchCurrentPr(repoRoot);
        if (pr && pr.url) {
          this.cachedPr = pr;
          this.refresh();
          await vscode.env.openExternal(vscode.Uri.parse(pr.url));
        } else {
          const action = await vscode.window.showInformationMessage(
            `Nenhum Pull Request aberto foi encontrado para a branch '${branch || 'atual'}'.`,
            'Criar PR agora',
            'Cancelar'
          );
          if (action === 'Criar PR agora') {
            await this.openCreatePr();
          }
        }
      }
    );
  }

  /**
   * One-click: Redireciona para a página de abertura de PR no GitHub.
   */
  public async openCreatePr(): Promise<void> {
    const repoRoot = this.currentRepoPath || await this.getRepoRoot();
    if (!repoRoot) {
      vscode.window.showWarningMessage('Nenhum repositório Git vinculado ao projeto aberto foi encontrado.');
      return;
    }

    const branch = this.currentBranch || await this.getCurrentBranch(repoRoot);
    if (!branch) {
      vscode.window.showWarningMessage('Não foi possível identificar a branch atual para criar o PR.');
      return;
    }

    // Alerta caso esteja na branch principal
    if (['master', 'main', 'develop', 'release'].includes(branch.toLowerCase())) {
      const proceed = await vscode.window.showWarningMessage(
        `Você está na branch principal '${branch}'. Geralmente PRs são criados a partir de branches de feature. Deseja continuar?`,
        'Continuar',
        'Cancelar'
      );
      if (proceed !== 'Continuar') {
        return;
      }
    }

    // Verifica se a branch foi enviada (pushed) para o remoto
    let hasRemoteTracking = false;
    try {
      await this.runCommand(`git rev-parse --verify @{u}`, repoRoot);
      hasRemoteTracking = true;
    } catch {
      hasRemoteTracking = false;
    }

    if (!hasRemoteTracking) {
      try {
        const { stdout } = await this.runCommand(`git ls-remote --heads origin ${branch}`, repoRoot);
        if (stdout.trim().length > 0) {
          hasRemoteTracking = true;
        }
      } catch {
        hasRemoteTracking = false;
      }
    }

    if (!hasRemoteTracking) {
      const pushChoice = await vscode.window.showWarningMessage(
        `A branch '${branch}' ainda não foi enviada para o repositório remoto. Deseja fazer o push agora para abrir o PR?`,
        'Fazer Push e Abrir PR',
        'Cancelar'
      );
      if (pushChoice !== 'Fazer Push e Abrir PR') {
        return;
      }

      const pushed = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Fazendo push da branch '${branch}' para o remoto...`,
          cancellable: false
        },
        async () => {
          try {
            await this.runCommand(`git push -u origin ${branch}`, repoRoot);
            return true;
          } catch (err: any) {
            const msg = err?.stderr || err?.message || 'Falha desconhecida no git push';
            vscode.window.showErrorMessage(`Erro ao enviar branch: ${msg}`);
            return false;
          }
        }
      );

      if (!pushed) return;
    }

    // Abertura da página de PR via gh CLI ou compare URL
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Abrindo página de abertura de PR no GitHub...',
        cancellable: false
      },
      async () => {
        try {
          const { stdout, stderr } = await this.runCommand(
            'gh pr create --web',
            repoRoot,
            { BROWSER: 'echo' }
          );

          const match = (stdout + '\n' + stderr).match(/https:\/\/github\.com\/[^\s]+/);
          if (match && match[0]) {
            const prUrl = match[0].trim();
            this.log(`URL de criação obtida via gh: ${prUrl}`);
            await vscode.env.openExternal(vscode.Uri.parse(prUrl));
            return;
          }

          const compareUrl = await this.buildCompareUrl(repoRoot, branch);
          if (compareUrl) {
            this.log(`URL de criação construída: ${compareUrl}`);
            await vscode.env.openExternal(vscode.Uri.parse(compareUrl));
          } else {
            await this.runCommand('gh pr create --web', repoRoot);
          }
        } catch (err: any) {
          this.log(`Erro ao rodar gh pr create --web: ${err?.stderr || err?.message}`);

          const compareUrl = await this.buildCompareUrl(repoRoot, branch);
          if (compareUrl) {
            await vscode.env.openExternal(vscode.Uri.parse(compareUrl));
          } else {
            vscode.window.showErrorMessage(
              `Não foi possível abrir o PR: ${err?.stderr || err?.message || 'Erro no gh CLI'}`
            );
          }
        }
      }
    );
  }

  private async buildCompareUrl(repoRoot: string, branch: string): Promise<string | null> {
    try {
      const { stdout } = await this.runCommand(
        'gh repo view --json owner,name,defaultBranchRef',
        repoRoot
      );
      const repo = JSON.parse(stdout.trim()) as RepoInfo;
      const owner = repo.owner.login;
      const name = repo.name;
      const baseBranch = repo.defaultBranchRef?.name || 'master';
      const encodedBranch = encodeURIComponent(branch);

      return `https://github.com/${owner}/${name}/compare/${baseBranch}...${encodedBranch}?expand=1`;
    } catch {
      try {
        const { stdout } = await this.runCommand('git config --get remote.origin.url', repoRoot);
        const remote = stdout.trim();
        const match = remote.match(/github\.com[:/]([^/]+)\/([^/.]+)/);
        if (match) {
          const owner = match[1];
          const name = match[2];
          const encodedBranch = encodeURIComponent(branch);
          return `https://github.com/${owner}/${name}/compare/master...${encodedBranch}?expand=1`;
        }
      } catch {
        // ignora
      }
      return null;
    }
  }

  public dispose(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.debounceTimeout) {
      clearTimeout(this.debounceTimeout);
      this.debounceTimeout = null;
    }
    this.viewPrItem.dispose();
    this.createPrItem.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}

export function activate(context: vscode.ExtensionContext) {
  const manager = new GhPrStatusBarManager(context);
  context.subscriptions.push(manager);

  // Registra comandos sob 'gh-pr-statusbar' e compatibilidade 'tiny-gh'
  const registerBoth = (cmdPrimary: string, cmdSecondary: string, handler: () => Promise<void>) => {
    context.subscriptions.push(vscode.commands.registerCommand(cmdPrimary, handler));
    context.subscriptions.push(vscode.commands.registerCommand(cmdSecondary, handler));
  };

  registerBoth('gh-pr-statusbar.openCreatePr', 'tiny-gh.openCreatePr', async () => {
    await manager.openCreatePr();
  });

  registerBoth('gh-pr-statusbar.openCurrentPr', 'tiny-gh.openCurrentPr', async () => {
    await manager.openCurrentPr();
  });

  registerBoth('gh-pr-statusbar.refresh', 'tiny-gh.refresh', async () => {
    await manager.refresh();
    vscode.window.showInformationMessage('Status do GitHub PR atualizado.');
  });
}

export function deactivate() {}
