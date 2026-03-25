import * as vscode from 'vscode';
import { FileState } from '../types';
import { FileStateManager } from './fileStateManager';
import { DiffWebviewPanel } from './diffWebviewPanel';
import { hasDiff } from '../utils/diff';

/**
 * Provider for managing diff webview operations
 * Now using Monaco's built-in diff algorithm in the webview
 */
export class DiffWebviewProvider {
  private extensionUri: vscode.Uri;
  private fileStateManager: FileStateManager;
  private onRefresh?: (filePath: string, isBatch?: boolean) => void;
  private currentFilePath: string | undefined;
  private documentChangeDisposable: vscode.Disposable | undefined;

  // Real-time file tracking
  private externalRefreshDebounceTimer: NodeJS.Timeout | undefined;
  // Track files being internally updated (per-file instead of global boolean)
  private internalUpdateFiles: Set<string> = new Set();
  // Track last refreshed content to prevent redundant refreshes (now using direct string comparison)
  private lastRefreshedOriginal: Map<string, string> = new Map();
  private lastRefreshedCurrent: Map<string, string> = new Map();

  constructor(
    extensionUri: vscode.Uri,
    fileStateManager: FileStateManager,
    onRefresh?: (filePath: string, isBatch?: boolean) => void
  ) {
    this.extensionUri = extensionUri;
    this.fileStateManager = fileStateManager;
    this.onRefresh = onRefresh;

    // Listen to document changes for external file modifications
    this.documentChangeDisposable = vscode.workspace.onDidChangeTextDocument(event => {
      const filePath = event.document.uri.fsPath;

      // Skip if this file is being internally updated by accept/reject operation
      if (this.currentFilePath && filePath === this.currentFilePath &&
          !this.internalUpdateFiles.has(filePath)) {
        this.debouncedExternalRefresh(filePath);
      }
    });
  }

  public dispose(): void {
    if (this.documentChangeDisposable) {
      this.documentChangeDisposable.dispose();
    }
    if (this.externalRefreshDebounceTimer) {
      clearTimeout(this.externalRefreshDebounceTimer);
    }
    this.internalUpdateFiles.clear();
  }

  /**
   * Debounced refresh for external file changes
   * Prevents excessive refreshes when file is modified rapidly
   */
  private debouncedExternalRefresh(filePath: string): void {
    if (this.externalRefreshDebounceTimer) {
      clearTimeout(this.externalRefreshDebounceTimer);
    }
    this.externalRefreshDebounceTimer = setTimeout(() => {
      this.refreshWebview(filePath);
    }, 100);
  }

  /**
   * Check if state has valid file state (null for new files, string for existing files)
   */
  private hasValidFileState(state: FileState | undefined): boolean {
    return state !== undefined && state.state === 1 &&
      (state.originalFile === null || typeof state.originalFile === 'string');
  }

  /**
   * Open diff view for the specified file
   */
  public async openDiffView(filePath: string): Promise<void> {
    const state = this.fileStateManager.getState(filePath);
    if (!this.hasValidFileState(state)) {
      vscode.window.showWarningMessage('该文件没有待处理的变更。');
      return;
    }

    // Focus the sidebar to show the codediff extension's view
    await vscode.commands.executeCommand('workbench.view.extension.claudediff-sidebar');

    // Read current file content (openTextDocument doesn't open a tab, just loads into memory)
    const uri = vscode.Uri.file(filePath);
    const doc = await vscode.workspace.openTextDocument(uri);
    const currentContent = doc.getText();
    // null for new files, use empty string for diff comparison
    const originalContent = state!.originalFile ?? '';

    // Clear cached content when opening a new file to ensure fresh refresh
    if (this.currentFilePath !== filePath) {
      this.lastRefreshedOriginal.delete(filePath);
      this.lastRefreshedCurrent.delete(filePath);
    }
    this.currentFilePath = filePath;

    // Open webview panel with new callback signatures
    // Webview now computes diff and sends back new content
    DiffWebviewPanel.createOrShow(
      this.extensionUri,
      filePath,
      originalContent,
      currentContent,
      (newOriginal: string) => this.handleAccept(filePath, newOriginal),
      (newCurrent: string) => this.handleReject(filePath, newCurrent)
    );
  }

  /**
   * Handle accept operation - Webview has computed the new original content
   * Accept: update originalFile to match the accepted changes, don't modify current file
   */
  private async handleAccept(filePath: string, newOriginal: string): Promise<void> {
    const state = this.fileStateManager.getState(filePath);
    const isNewFile = state?.originalFile === null;

    if (isNewFile) {
      await this.fileStateManager.resetToClean(filePath);
      this.closePanel();
      this.onRefresh?.(filePath);
      return;
    }

    await this.fileStateManager.updateOriginalFile(filePath, newOriginal);

    const uri = vscode.Uri.file(filePath);
    const doc = await vscode.workspace.openTextDocument(uri);
    const currentContent = doc.getText();

    const diffResult = hasDiff(newOriginal, currentContent);

    if (!diffResult) {
      await this.fileStateManager.resetToClean(filePath);
      this.closePanel();
    } else {
      const panel = DiffWebviewPanel.getCurrentPanel();
      if (panel) {
        panel.refresh(newOriginal, currentContent);
      }
    }

    this.onRefresh?.(filePath);
  }

  /**
   * Handle reject operation - Webview has computed the new current content
   * Reject: restore the current file with original content for this hunk
   */
  private async handleReject(filePath: string, newCurrent: string): Promise<void> {
    const state = this.fileStateManager.getState(filePath);
    const uri = vscode.Uri.file(filePath);

    const isNewFile = state?.originalFile === null;

    if (isNewFile) {
      try {
        await vscode.workspace.fs.delete(uri);
      } catch {
        // File may have already been deleted
      }
      await this.fileStateManager.delete(filePath);

      this.closePanel();
      this.onRefresh?.(filePath);
      return;
    }

    const doc = await vscode.workspace.openTextDocument(uri);

    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), newCurrent);
    const applied = await vscode.workspace.applyEdit(edit);

    if (!applied) {
      vscode.window.showErrorMessage('无法应用还原操作。');
      return;
    }

    const diffResult = hasDiff(state!.originalFile ?? '', newCurrent);

    if (!diffResult) {
      await this.fileStateManager.resetToClean(filePath);
      this.closePanel();
    }

    this.onRefresh?.(filePath);
  }

  /**
   * Refresh the webview after external file change
   */
  private async refreshWebview(filePath: string): Promise<void> {
    const state = this.fileStateManager.getState(filePath);

    if (!state || !this.hasValidFileState(state)) {
      this.closePanel();
      this.lastRefreshedOriginal.delete(filePath);
      this.lastRefreshedCurrent.delete(filePath);
      return;
    }

    const uri = vscode.Uri.file(filePath);
    const doc = await vscode.workspace.openTextDocument(uri);
    const currentContent = doc.getText();

    const lastOriginal = this.lastRefreshedOriginal.get(filePath);
    const lastCurrent = this.lastRefreshedCurrent.get(filePath);
    const originalContent = state.originalFile ?? '';

    if (lastOriginal === originalContent && lastCurrent === currentContent) {
      return;
    }

    this.lastRefreshedOriginal.set(filePath, originalContent);
    this.lastRefreshedCurrent.set(filePath, currentContent);

    const diffResult = hasDiff(state.originalFile ?? '', currentContent);

    if (!diffResult) {
      this.closePanel();
      this.lastRefreshedOriginal.delete(filePath);
      this.lastRefreshedCurrent.delete(filePath);
      this.fileStateManager.checkAndTransitionToClean(filePath, currentContent);
      this.onRefresh?.(filePath);
      return;
    }

    const panel = DiffWebviewPanel.getCurrentPanel();
    if (panel) {
      panel.refresh(state.originalFile ?? '', currentContent);
    }
  }

  /**
   * Close the current panel
   */
  private closePanel(): void {
    // Clear current file path to stop external refresh tracking
    const previousPath = this.currentFilePath;
    this.currentFilePath = undefined;

    // Clear cached content for the previous file
    if (previousPath) {
      this.lastRefreshedOriginal.delete(previousPath);
      this.lastRefreshedCurrent.delete(previousPath);
    }

    const panel = DiffWebviewPanel.getCurrentPanel();
    if (panel) {
      panel.dispose();
    }
  }

  /**
   * Accept all hunks for a file
   */
  public async acceptAll(filePath: string, isBatch: boolean = false): Promise<void> {
    const state = this.fileStateManager.getState(filePath);
    if (!state || state.state !== 1) {
      vscode.window.showWarningMessage('该文件没有待处理的变更。');
      return;
    }

    const uri = vscode.Uri.file(filePath);

    // Check if file exists
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      // File doesn't exist, remove from tracking
      await this.fileStateManager.delete(filePath);
      if (!isBatch) {
        this.onRefresh?.(filePath);
      }
      return;
    }

    await this.fileStateManager.resetToClean(filePath);

    this.closePanel();
    if (!isBatch) {
      this.onRefresh?.(filePath);
    }
  }

  /**
   * Reject all hunks for a file
   */
  public async rejectAll(filePath: string, isBatch: boolean = false): Promise<void> {
    const state = this.fileStateManager.getState(filePath);
    if (!state || state.state !== 1) {
      vscode.window.showWarningMessage('该文件没有待处理的变更。');
      return;
    }

    const uri = vscode.Uri.file(filePath);

    // Check if this is a new file (originalFile === null)
    if (state.originalFile === null) {
      // For new files, reject means delete the file
      try {
        await vscode.workspace.fs.delete(uri);
      } catch {
        // File may have already been deleted
      }
      await this.fileStateManager.delete(filePath);
      // Close panel and notify (skip if batch operation)
      this.closePanel();
      vscode.window.showInformationMessage('已删除新文件。');
      if (!isBatch) {
        this.onRefresh?.(filePath);
      }
      return;
    }

    // Check if file exists first
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      // File doesn't exist, remove from tracking
      await this.fileStateManager.delete(filePath);
      if (!isBatch) {
        this.onRefresh?.(filePath);
      }
      return;
    }

    // For existing files, restore original content
    const doc = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), state.originalFile!);
    const applied = await vscode.workspace.applyEdit(edit);

    if (!applied) {
      vscode.window.showErrorMessage('无法还原文件。');
      return;
    }

    // Reset to clean state
    await this.fileStateManager.resetToClean(filePath);
    // Close panel and notify (skip if batch operation)
    this.closePanel();
    if (!isBatch) {
      this.onRefresh?.(filePath);
    }
  }
}
