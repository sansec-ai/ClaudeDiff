import * as vscode from 'vscode';
import { FileState } from '../types';
import { computeDiffStats, DiffStats } from '../utils/diff';

interface FileItem {
	filePath: string;
	baseName: string;
	dirName: string;
	stats?: DiffStats;
}

/**
 * TreeDataProvider for pending files with badge support
 */
export class PendingFilesTreeDataProvider implements vscode.TreeDataProvider<FileItem> {
	private _onDidChangeTreeData = new vscode.EventEmitter<FileItem[] | undefined | void>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

	private view: vscode.TreeView<FileItem> | undefined;
	private getPendingFiles: () => Promise<FileState[]>;
	private fileStates: Map<string, FileState> = new Map();

	constructor(
		getPendingFiles: () => Promise<FileState[]>
	) {
		this.getPendingFiles = getPendingFiles;
	}

	/**
	 * Set the TreeView instance
	 */
	public setTreeView(treeView: vscode.TreeView<FileItem>): void {
		this.view = treeView;
	}

	/**
	 * Refresh the tree view and update badge
	 */
	public async refresh(): Promise<void> {
		const pendingFiles = await this.getPendingFiles();

		// Build file states map for quick lookup
		this.fileStates.clear();
		for (const file of pendingFiles) {
			this.fileStates.set(file.filePath, file);
		}

		// Update badge with pending files count
		if (this.view) {
			if (pendingFiles.length > 0) {
				this.view.badge = {
					tooltip: `${pendingFiles.length} 个待处理文件`,
					value: pendingFiles.length
				};
			} else {
				this.view.badge = undefined;
			}

			// If no pending files, switch back to Explorer
			if (pendingFiles.length === 0) {
				await vscode.commands.executeCommand('workbench.view.explorer');
			}
		}

		// Fire change event to refresh tree
		this._onDidChangeTreeData.fire();
	}

	/**
	 * Get tree item for a file
	 */
	public getTreeItem(element: FileItem): vscode.TreeItem {
		const treeItem = new vscode.TreeItem(
			element.baseName,
			vscode.TreeItemCollapsibleState.None
		);

		treeItem.description = element.dirName;
		treeItem.tooltip = element.filePath;

		// Add icon and stats to the label
		if (element.stats) {
			const added = element.stats.added;
			const removed = element.stats.removed;
			treeItem.label = `${element.baseName} (+${added} / -${removed})`;
		}

		// Set icon based on whether file is pending
		treeItem.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.blue'));

		// Set command to open diff
		treeItem.command = {
			command: 'claudediff.openDiff',
			arguments: [element.filePath],
			title: '打开差异对比'
		};

		// Add context menu
		treeItem.contextValue = 'fileItem';
		treeItem.resourceUri = vscode.Uri.file(element.filePath);

		return treeItem;
	}

	/**
	 * Get children (files) for the tree view
	 */
	public async getChildren(): Promise<FileItem[]> {
		const pendingFiles = await this.getPendingFiles();

		const items: FileItem[] = [];
		for (const file of pendingFiles) {
			const filePath = file.filePath;
			const baseName = filePath.split(/[/\\]/).pop() || filePath;
			const dirName = filePath.split(/[/\\]/).slice(-2, -1)[0] || '';

			// Compute diff stats
			let stats: DiffStats | undefined;
			const currentContent = await this.getCurrentContent(filePath);
			if (currentContent !== null) {
				const originalContent = file.originalFile ?? '';
				stats = computeDiffStats(originalContent, currentContent);
			}

			items.push({
				filePath,
				baseName,
				dirName,
				stats
			});
		}

		return items;
	}

	/**
	 * Get current content of a file
	 */
	private async getCurrentContent(filePath: string): Promise<string | null> {
		try {
			const uri = vscode.Uri.file(filePath);
			const doc = await vscode.workspace.openTextDocument(uri);
			return doc.getText();
		} catch {
			return null;
		}
	}

	/**
	 * Get parent element (not used for flat list)
	 */
	public getParent(): undefined {
		return undefined;
	}
}
