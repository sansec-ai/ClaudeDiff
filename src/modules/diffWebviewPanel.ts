import * as vscode from 'vscode';
import path from 'path';

/**
 * Manages a single Webview panel for displaying diff with accept/reject actions
 * Now using Monaco DiffEditor with built-in diff algorithm
 *
 * Architecture:
 * - Extension only passes original and current content to Webview
 * - Webview uses Monaco's built-in diff algorithm (getLineChanges())
 * - Accept/Reject operations are computed in Webview and sent back to Extension
 */
export class DiffWebviewPanel {
  private static currentPanel: DiffWebviewPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private disposables: vscode.Disposable[] = [];

  private filePath: string = '';
  private originalContent: string = '';
  private currentContent: string = '';

  private onAccept?: (newOriginal: string, newCurrent?: string) => Promise<void>;
  private onReject?: (newCurrent: string) => Promise<void>;
  private onDispose?: () => void;

  /**
   * Create or show the webview panel
   */
  public static createOrShow(
    extensionUri: vscode.Uri,
    filePath: string,
    originalContent: string,
    currentContent: string,
    onAccept: (newOriginal: string, newCurrent?: string) => Promise<void>,
    onReject: (newCurrent: string) => Promise<void>,
    onDispose?: () => void
  ): void {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    // If we already have a panel, show it and update its content
    if (DiffWebviewPanel.currentPanel) {
      DiffWebviewPanel.currentPanel.panel.reveal(column);
      DiffWebviewPanel.currentPanel.update(filePath, originalContent, currentContent);
      DiffWebviewPanel.currentPanel.onAccept = onAccept;
      DiffWebviewPanel.currentPanel.onReject = onReject;
      if (onDispose) {
        DiffWebviewPanel.currentPanel.onDispose = onDispose;
      }
      return;
    }

    // Otherwise, create a new panel
    const panel = vscode.window.createWebviewPanel(
      'codediff.diff',
      `Diff: ${path.basename(filePath)}`,
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(extensionUri, 'res', 'webview'),
          vscode.Uri.joinPath(extensionUri, 'node_modules', 'monaco-editor')
        ]
      }
    );

    DiffWebviewPanel.currentPanel = new DiffWebviewPanel(
      panel,
      extensionUri,
      filePath,
      originalContent,
      currentContent,
      onAccept,
      onReject,
      onDispose
    );
  }

  /**
   * Private constructor
   */
  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    filePath: string,
    originalContent: string,
    currentContent: string,
    onAccept: (newOriginal: string) => Promise<void>,
    onReject: (newCurrent: string) => Promise<void>,
    onDispose?: () => void
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.filePath = filePath;
    this.originalContent = originalContent;
    this.currentContent = currentContent;
    this.onAccept = onAccept;
    this.onReject = onReject;
    this.onDispose = onDispose;

    // Set the webview's initial HTML content
    this.updateWebviewContent();

    // Listen for when the panel is disposed
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    // Handle messages from the webview
    this.panel.webview.onDidReceiveMessage(
      async (message) => {
        switch (message.type) {
          case 'ready':
            // Webview is ready, send initial data
            this.sendDataToWebview();
            break;

          case 'accept':
            // Webview computed new content after accept
            await this.handleAccept(message.newOriginal, message.newCurrent);
            break;

          case 'reject':
            // Webview computed new content after reject
            await this.handleReject(message.newOriginal, message.newCurrent);
            break;
        }
      },
      null,
      this.disposables
    );
  }

  /**
   * Update the panel with new content
   */
  public update(filePath: string, originalContent: string, currentContent: string): void {
    this.filePath = filePath;
    this.originalContent = originalContent;
    this.currentContent = currentContent;

    // Update panel title
    this.panel.title = `Diff: ${path.basename(filePath)}`;

    // Send updated data to webview
    this.sendDataToWebview();
  }

  /**
   * Refresh the panel (after accept/reject operation)
   */
  public refresh(originalContent?: string, currentContent?: string): void {
    if (originalContent !== undefined) {
      this.originalContent = originalContent;
    }
    if (currentContent !== undefined) {
      this.currentContent = currentContent;
    }
    this.sendDataToWebview();
  }

  /**
   * Reveal the panel to bring it back to focus
   */
  public reveal(): void {
    this.panel.reveal(this.panel.viewColumn);
  }

  /**
   * Handle accept action - update original file with new content
   */
  private async handleAccept(newOriginal: string, newCurrent: string): Promise<void> {
    this.originalContent = newOriginal;
    this.currentContent = newCurrent;
    if (this.onAccept) {
      await this.onAccept(newOriginal, newCurrent);
    }
  }

  /**
   * Handle reject action - update current file with original content
   */
  private async handleReject(newOriginal: string, newCurrent: string): Promise<void> {
    this.originalContent = newOriginal;
    this.currentContent = newCurrent;

    if (this.onReject) {
      await this.onReject(newCurrent);
    }
  }

  /**
   * Send data to webview - only original and current content
   * Webview will compute diff using Monaco's built-in algorithm
   */
  private sendDataToWebview(): void {
    this.panel.webview.postMessage({
      type: 'update',
      filename: path.basename(this.filePath),
      original: this.originalContent,
      current: this.currentContent
    });
  }

  /**
   * Get URI for a webview resource
   */
  private getWebviewUri(path: string): vscode.Uri {
    return this.panel.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, path)
    );
  }

  /**
   * Update the webview's HTML content
   */
  private updateWebviewContent(): void {
    this.panel.webview.html = this.getHtmlContent();
  }

  /**
   * Get the HTML content for the webview using Monaco DiffEditor
   */
  private getHtmlContent(): string {
    const cssUri = this.getWebviewUri('res/webview/diff.monaco.css');
    const jsUri = this.getWebviewUri('res/webview/diff.monaco.js');
    const monacoBaseUri = this.getWebviewUri('node_modules/monaco-editor/min');
    const monacoCssUri = this.getWebviewUri('node_modules/monaco-editor/min/vs/editor/editor.main.css');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${this.panel.webview.cspSource} 'unsafe-inline'; script-src ${this.panel.webview.cspSource} 'unsafe-inline' 'unsafe-eval' blob:; worker-src ${this.panel.webview.cspSource} blob:; font-src ${this.panel.webview.cspSource} data:; connect-src ${this.panel.webview.cspSource};">
  <link rel="stylesheet" href="${monacoCssUri}">
  <link rel="stylesheet" href="${cssUri}">
  <title>CodeDiff - Diff 视图</title>
</head>
<body>
  <div class="container">
    <div id="loading" class="loading">
      <div class="loading-spinner"></div>
      <div class="loading-text">加载 Monaco Editor...</div>
    </div>
    <div id="editor-container" class="editor-container" style="display: none;"></div>
    <div id="no-diff" class="no-diff" style="display: none;">
      <div class="no-diff-content">
        <div class="no-diff-icon">✓</div>
        <div class="no-diff-text">文件无差异</div>
        <div class="no-diff-hint">所有修改已接受或文件已还原</div>
      </div>
    </div>
  </div>
  <script src="${monacoBaseUri}/vs/loader.js"></script>
  <script src="${jsUri}"></script>
  <script>
    // Configure Monaco path
    require.config({
      paths: { 'vs': '${monacoBaseUri}/vs' }
    });

    // Configure Monaco environment for workers
    window.MonacoEnvironment = {
      getWorker: function(workerId, label) {
        const workerMap = {
          'css': 'vs/assets/css.worker',
          'editorWorkerService': 'vs/assets/editor.worker',
          'html': 'vs/assets/html.worker',
          'json': 'vs/assets/json.worker',
          'typescript': 'vs/assets/ts.worker',
          'javascript': 'vs/assets/ts.worker'
        };
        const workerPath = workerMap[label] || workerMap['editorWorkerService'];
        const workerUrl = '${monacoBaseUri}/' + workerPath + '.js';

        try {
          return new Worker(workerUrl);
        } catch (e) {
          console.warn('[Monaco] Worker creation failed, using main thread fallback');
          return null;
        }
      }
    };

    // Load Monaco and initialize
    require(['vs/editor/editor.main'], function() {
      console.log('[Monaco Loader] Monaco editor.main loaded');
      if (window.initMonaco) {
        console.log('[Monaco Loader] Calling initMonaco');
        window.initMonaco();
      } else {
        console.error('[Monaco Loader] initMonaco not found!');
      }
    });
  </script>
</body>
</html>`;
  }

  /**
   * Dispose of the panel
   */
  public dispose(): void {
    DiffWebviewPanel.currentPanel = undefined;

    // Notify dispose callback if exists
    if (this.onDispose) {
      this.onDispose();
    }

    this.panel.dispose();

    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }

  /**
   * Get the current panel instance
   */
  public static getCurrentPanel(): DiffWebviewPanel | undefined {
    return DiffWebviewPanel.currentPanel;
  }
}
