import * as vscode from 'vscode';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { FileStateManager } from './modules/fileStateManager';
import { LogWatcher } from './modules/logWatcher';
import { DiffWebviewProvider } from './modules/diffWebviewProvider';
import { PendingFilesWebviewProvider } from './modules/pendingFilesWebviewProvider';
import { PendingFilesTreeDataProvider } from './modules/pendingFilesTreeDataProvider';
/*
 * 安装跨平台 Claude Hook 脚本
 * Windows: 复制 post_tool_hook.ps1 到 %USERPROFILE%\.claude\ 并修改 settings.json
 * Linux: 复制 post_tool_hook.sh 到 ~/.claude/ 并修改 settings.json
 */
function installClaudeHook(extensionPath: string): void {
    const homeDir = os.homedir();
    const claudeDir = path.join(homeDir, '.claude');
    const isWindows = process.platform === 'win32';

    // 确保 .claude 目录存在
    if (!fs.existsSync(claudeDir)) {
        fs.mkdirSync(claudeDir, { recursive: true });
    }

    // 根据平台选择脚本文件
    let hookScriptPath: string;
    if (isWindows) {
        hookScriptPath = path.join(extensionPath, 'scripts', 'post_tool_hook.ps1');
    } else {
        hookScriptPath = path.join(extensionPath, 'scripts', 'post_tool_hook.sh');
    }

    // 目标路径
    const destScriptPath = isWindows
        ? path.join(claudeDir, 'post_tool_hook.ps1')
        : path.join(claudeDir, 'post_tool_hook.sh');

    // 复制脚本文件
    if (fs.existsSync(hookScriptPath)) {
        fs.copyFileSync(hookScriptPath, destScriptPath);
        // Linux 下需要添加执行权限
        if (!isWindows) {
            fs.chmodSync(destScriptPath, '755');
        }
    } else {
        console.error(`Hook script not found: ${hookScriptPath}`);
        return;
    }

    // 修改 settings.json
    const settingsPath = path.join(claudeDir, 'settings.json');
    let currentConfig: any = {};

    if (fs.existsSync(settingsPath)) {
        try {
            currentConfig = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        } catch (e) {
            console.error('Failed to parse settings.json:', e);
        }
    }

    // 构建 hook 配置
    const postToolUseConfig = {
        "matcher": "Write|Edit",
        "hooks": [
            {
                "type": "command",
                "command": isWindows
                    ? `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${homeDir}\\.claude\\post_tool_hook.ps1"`
                    : "~/.claude/post_tool_hook.sh"
            }
        ]
    };

    // 初始化 hooks 对象
    if (!currentConfig['hooks']) {
        currentConfig['hooks'] = {};
    }
    if (!currentConfig['hooks']['PostToolUse']) {
        currentConfig['hooks']['PostToolUse'] = [];
    }

    // 检查是否已存在相同的 hook
    const hookExists = currentConfig['hooks']['PostToolUse'].some((item: any) => {
        return (item.hooks || []).some((hook: any) => {
            if (isWindows) {
                return hook.command?.includes('post_tool_hook.ps1');
            } else {
                return hook.command?.includes('post_tool_hook.sh');
            }
        });
    });

    // 只有不存在时才添加 hook
    if (!hookExists) {
        currentConfig['hooks']['PostToolUse'].push(postToolUseConfig);
        fs.writeFileSync(settingsPath, JSON.stringify(currentConfig, null, 2));
    }
}

let fileStateManager: FileStateManager;
let logWatcher: LogWatcher;
let pendingFilesWebviewProvider: PendingFilesWebviewProvider;
let pendingFilesTreeDataProvider: PendingFilesTreeDataProvider;
let diffWebviewProvider: DiffWebviewProvider;

export async function activate(context: vscode.ExtensionContext) {
    // Install Claude hook for cross-platform
    installClaudeHook(context.extensionPath);

    // Initialize modules
    fileStateManager = new FileStateManager(context, async (_filePath: string | null) => {
        pendingFilesWebviewProvider?.refresh();
        await pendingFilesTreeDataProvider?.refresh();
    });

    // Initialize pending files webview provider for sidebar
    pendingFilesWebviewProvider = new PendingFilesWebviewProvider(
        context,
        async () => fileStateManager.getPendingFiles()
    );

    // Initialize pending files tree data provider for badge support
    pendingFilesTreeDataProvider = new PendingFilesTreeDataProvider(
        async () => fileStateManager.getPendingFiles()
    );

    // Set up callback to refresh badge after batch operations
    pendingFilesWebviewProvider.onRefresh = async (_filePath: string, isBatch?: boolean) => {
        if (isBatch) {
            await pendingFilesTreeDataProvider?.refresh();
        }
    };

    // Register webview view
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            PendingFilesWebviewProvider.viewType,
            pendingFilesWebviewProvider,
            { webviewOptions: { retainContextWhenHidden: true } }
        )
    );

    // Register tree view for activity bar with badge support
    const treeView = vscode.window.createTreeView('claudediff.pendingFilesTree', {
        treeDataProvider: pendingFilesTreeDataProvider,
        showCollapseAll: false,
        canSelectMany: false
    });
    pendingFilesTreeDataProvider.setTreeView(treeView);
    context.subscriptions.push(treeView);

    // Initialize diff webview provider
    diffWebviewProvider = new DiffWebviewProvider(
        context.extensionUri,
        fileStateManager,
        async (_filePath: string, isBatch?: boolean) => {
            // Skip refresh for batch operations, they will be refreshed manually after all files are processed
            if (!isBatch) {
                pendingFilesWebviewProvider?.refresh();
                await pendingFilesTreeDataProvider?.refresh();
            }
        }
    );

    // Initialize log watcher
    logWatcher = new LogWatcher(context, fileStateManager);
    logWatcher.start();

    // Register openDiff command - now uses Webview
    context.subscriptions.push(
        vscode.commands.registerCommand('claudediff.openDiff', async (filePath: string) => {
            await diffWebviewProvider.openDiffView(filePath);
        })
    );

    // Register accept all action
    context.subscriptions.push(
        vscode.commands.registerCommand('claudediff.acceptAllAction', async (filePath: string, isBatch: boolean = false) => {
            await diffWebviewProvider.acceptAll(filePath, isBatch);
        })
    );

    // Register reject all action
    context.subscriptions.push(
        vscode.commands.registerCommand('claudediff.rejectAllAction', async (filePath: string, isBatch: boolean = false) => {
            await diffWebviewProvider.rejectAll(filePath, isBatch);
        })
    );
}

export function deactivate() {
    logWatcher?.stop();
    diffWebviewProvider?.dispose();
    fileStateManager?.dispose();
}