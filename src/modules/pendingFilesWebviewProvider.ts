import * as vscode from 'vscode';
import path from 'path';
import { FileState } from '../types';
import { hasDiff, computeDiffStats, DiffStats } from '../utils/diff';

interface FileItem {
	filePath: string;
	baseName: string;
	dirName: string;
	stats?: DiffStats;
}

/**
 * Custom Webview View for pending files with colored diff stats
 */
export class PendingFilesWebviewProvider implements vscode.WebviewViewProvider {
	public static readonly viewType = 'claudediff.pendingFilesWebview';

	private readonly extensionUri: vscode.Uri;
	private view: vscode.WebviewView | undefined;
	private getPendingFiles: () => Promise<FileState[]>;
	private disposables: vscode.Disposable[] = [];

	// Callback to refresh badge in tree data provider
	public onRefresh?: (filePath: string, isBatch?: boolean) => void;

	// Refresh control: debounce + version to prevent race conditions
	private refreshVersion = 0;
	private refreshTimer: NodeJS.Timeout | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		getPendingFiles: () => Promise<FileState[]>
	) {
		this.extensionUri = context.extensionUri;
		this.getPendingFiles = getPendingFiles;
	}

	public resolveWebviewView(
		webviewView: vscode.WebviewView,
		context: vscode.WebviewViewResolveContext,
		_token: vscode.CancellationToken
	): void {
		this.view = webviewView;

		// Configure webview
		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: [
				vscode.Uri.joinPath(this.extensionUri, 'res', 'webview')
			]
		};

		// Set HTML content
		webviewView.webview.html = this.getHtmlContent();

		// Handle messages from webview
		webviewView.webview.onDidReceiveMessage(async (message) => {
			switch (message.type) {
				case 'ready':
					// Send initial data
					this.refreshWebview();
					// Start listening for document changes to update stats in real-time
					this.startDocumentChangeListener();
					break;
				case 'openDiff':
					await vscode.commands.executeCommand('claudediff.openDiff', message.filePath);
					break;
				case 'acceptAll':
					await vscode.commands.executeCommand('claudediff.acceptAllAction', message.filePath);
					break;
				case 'rejectAll':
					await vscode.commands.executeCommand('claudediff.rejectAllAction', message.filePath);
					break;
				case 'acceptAllFiles':
					await this.acceptAllFiles();
					break;
				case 'rejectAllFiles':
					await this.rejectAllFiles();
					break;
			}
		});
	}

	/**
	 * Start listening for document changes to update stats in real-time
	 */
	private startDocumentChangeListener(): void {
		const disposable = vscode.workspace.onDidChangeTextDocument(() => {
			// Use the debounced refresh method
			this.refresh();
		});

		this.disposables.push(disposable);
	}

	/**
	 * Public refresh method with debounce
	 * Multiple calls within 100ms will be merged into one
	 */
	public refresh(): void {
		// Clear any pending refresh
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
		}
		// Debounce: wait 100ms before actually refreshing
		this.refreshTimer = setTimeout(() => {
			this.refreshWebview();
		}, 100);
	}

	private async getFileItems(): Promise<FileItem[]> {
		const pendingFiles = await this.getPendingFiles();
		const items: FileItem[] = [];

		for (const fileState of pendingFiles) {
			try {
				const uri = vscode.Uri.file(fileState.filePath);

				// Check if file exists first (before trying to read)
				try {
					await vscode.workspace.fs.stat(uri);
				} catch {
					continue; // Skip deleted files
				}

				// Get file content (openTextDocument doesn't open a tab, just loads into memory)
				const doc = await vscode.workspace.openTextDocument(uri);
				const currentContent = doc.getText();

				// Only include files that actually have pending changes
				const originalContent = fileState.originalFile ?? '';
				const diffResult = hasDiff(originalContent, currentContent);

				if (diffResult) {
					// Compute diff stats (added/removed lines)
					const stats = computeDiffStats(originalContent, currentContent);

					items.push({
						filePath: fileState.filePath,
						baseName: path.basename(fileState.filePath),
						dirName: path.dirname(fileState.filePath),
						stats: stats.added > 0 || stats.removed > 0 ? stats : undefined
					});
				}
			} catch (error) {
				console.error('[PendingFilesWebview] Error processing file:', fileState.filePath, error);
			}
		}
		return items;
	}

	/**
	 * Internal refresh with version control to prevent race conditions
	 */
	private refreshWebview(): void {
		if (!this.view) return;

		const currentVersion = ++this.refreshVersion;

		this.getFileItems().then(files => {
			// Only update UI if this is still the latest version
			if (currentVersion === this.refreshVersion && this.view) {
				this.view.webview.postMessage({
					type: 'update',
					files: files,
					totalCount: files.length
				});
			}
		}).catch(error => {
			console.error('[PendingFilesWebview] Error getting file items:', error);
		});
	}

	/**
	 * Accept all pending files (serial execution to ensure storage persistence)
	 */
	private async acceptAllFiles(): Promise<void> {
		const pendingFiles = await this.getPendingFiles();
		if (pendingFiles.length === 0) {
			return;
		}

		// Execute accept all for each file SERIALLY to ensure storage persistence
		// (pass isBatch=true to skip individual refresh)
		for (const fileState of pendingFiles) {
			await vscode.commands.executeCommand('claudediff.acceptAllAction', fileState.filePath, true);
		}

		// Trigger single refresh after all files are processed
		this.refresh();
		// Notify tree data provider to update badge
		this.onRefresh?.('', true);
	}

	/**
	 * Reject all pending files (serial execution to ensure storage persistence)
	 */
	private async rejectAllFiles(): Promise<void> {
		const pendingFiles = await this.getPendingFiles();
		if (pendingFiles.length === 0) {
			return;
		}

		// Execute reject all for each file SERIALLY to ensure storage persistence
		// (pass isBatch=true to skip individual refresh)
		for (const fileState of pendingFiles) {
			await vscode.commands.executeCommand('claudediff.rejectAllAction', fileState.filePath, true);
		}

		// Trigger single refresh after all files are processed
		this.refresh();
		// Notify tree data provider to update badge
		this.onRefresh?.('', true);
	}

	private getHtmlContent(): string {
		const styleUri = this.view?.webview.asWebviewUri(
			vscode.Uri.joinPath(this.extensionUri, 'res', 'webview', 'sidebar.css')
		);
		const jsUri = this.view?.webview.asWebviewUri(
			vscode.Uri.joinPath(this.extensionUri, 'res', 'webview', 'sidebar.js')
		);

		return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri}">
  <title>待处理文件</title>
</head>
<body>
  <div id="app">
    <div id="header" class="header" style="display: none;">
      <span class="file-count"></span>
      <div class="header-actions"></div>
    </div>
    <ul class="file-list" id="file-list"></ul>
    <div id="empty-state" class="empty-state" style="display: none;">
      <div class="empty-state-icon">📄</div>
      <div class="empty-state-text">暂无待处理的修改</div>
    </div>
  </div>
  <script src="${jsUri}"></script>
</body>
</html>`;
	}
}