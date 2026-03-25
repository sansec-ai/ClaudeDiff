//234
import * as vscode from 'vscode';
import { FileState, ToolEditEvent } from '../types';

const STORAGE_KEY = 'codediff.fileStates';
function normalizePath(filePath: string): string {
	return filePath.toLowerCase();
}

export class FileStateManager {
	private states: Map<string, FileState> = new Map();
	private context: vscode.ExtensionContext;
	private onStateChange?: (filePath: string | null) => void;
	private fileDeleteDisposable: vscode.Disposable | undefined;

	constructor(context: vscode.ExtensionContext, onStateChange?: (filePath: string | null) => void) {
		this.context = context;
		this.onStateChange = onStateChange;
		this.loadFromStorage();
		this.setupFileDeleteListener();
	}

	/**
	 * Setup listener for workspace file deletions
	 */
	private setupFileDeleteListener(): void {
		this.fileDeleteDisposable = vscode.workspace.onDidDeleteFiles(async (event) => {
			for (const deletedFile of event.files) {
				const normalizedPath = normalizePath(deletedFile.fsPath);
				const state = this.states.get(normalizedPath);

				if (state) {
					// File was deleted from workspace, remove from state manager
					this.states.delete(normalizedPath);
					await this.saveToStorage();
					this.notifyStateChange(normalizedPath);
				}
			}
		});
	}

	/**
	 * Get state for a specific file
	 */
	getState(filePath: string): FileState | undefined {
		return this.states.get(normalizePath(filePath));
	}

	/**
	 * Get all pending files (only files that still exist on disk)
	 * Note: Since we only store Pending files in states Map (Clean files are deleted),
	 * we don't need to check state value.
	 */
	async getPendingFiles(): Promise<FileState[]> {
		const pending: FileState[] = [];
		const toDelete: string[] = [];

		for (const state of this.states.values()) {
			const uri = vscode.Uri.file(state.filePath);
			try {
				await vscode.workspace.fs.stat(uri);
				pending.push(state);
			} catch {
				// File doesn't exist, mark for deletion
				toDelete.push(state.filePath);
			}
		}

		// Remove deleted files from state
		if (toDelete.length > 0) {
			for (const filePath of toDelete) {
				this.states.delete(filePath);
			}
			await this.saveToStorage();
		}

		return pending;
	}

	/**
	 * Handle TOOL_EDIT event - creates Pending state for file
	 * New logic: if file not in states, create Pending state directly
	 */
	async handleToolEdit(event: ToolEditEvent): Promise<void> {
		const normalizedPath = normalizePath(event.filePath);
		const { originalFile } = event;
		const existing = this.states.get(normalizedPath);

		// If already being tracked (state exists = Pending), skip
		if (existing) {
			return;
		}

		// Validate: only create Pending state if there's actually a difference
		// This prevents stale log events from incorrectly changing state
		try {
			const uri = vscode.Uri.file(normalizedPath);
			const data = await vscode.workspace.fs.readFile(uri);
			const currentContent = new TextDecoder().decode(data);

			// Compare: if originalFile is null (new file) or differs from current
			const hasDifference = originalFile === null || originalFile !== currentContent;


			if (!hasDifference) {
				return;
			}
		} catch (error) {
			// File might not exist, allow the transition
		}

		// Create new Pending state
		const newState: FileState = {
			filePath: normalizedPath,
			state: 1,
			originalFile: originalFile,
		};
		this.states.set(normalizedPath, newState);
		await this.saveToStorage();
		this.notifyStateChange(normalizedPath);
	}

	/**
	 * Update originalFile after Accept operation
	 */
	async updateOriginalFile(filePath: string, newOriginalFile: string): Promise<void> {
		const normalizedPath = normalizePath(filePath);
		const state = this.states.get(normalizedPath);

		if (state && state.state === 1) {
			state.originalFile = newOriginalFile;
			await this.saveToStorage();
		} else {
		}
	}

	/**
	 * Check if file has no more diffs and remove from tracking
	 * Returns true if removed (file is now clean)
	 * Note: Does NOT trigger notifyStateChange - caller should call it if needed
	 */
	async checkAndTransitionToClean(filePath: string, currentContent: string): Promise<boolean> {
		const normalizedPath = normalizePath(filePath);
		const state = this.states.get(normalizedPath);

		if (!state || state.originalFile === undefined) {
			return false;
		}

		const areEqual = state.originalFile === currentContent;

		if (areEqual) {
			// File is clean, remove from tracking entirely
			this.states.delete(normalizedPath);
			await this.saveToStorage();
			return true;
		}

		return false;
	}

	/**
	 * Remove file from tracking (file is now clean, no pending diffs)
	 * Instead of setting state to 0, we delete the record entirely
	 * Note: Does NOT trigger notifyStateChange - caller should call it if needed
	 */
	async resetToClean(filePath: string): Promise<void> {
		const normalizedPath = normalizePath(filePath);
		if (this.states.has(normalizedPath)) {
			this.states.delete(normalizedPath);
			await this.saveToStorage();
		}
	}

	/**
	 * Remove a file from tracking entirely
	 */
	async delete(filePath: string): Promise<void> {
		const normalizedPath = normalizePath(filePath);
		this.states.delete(normalizedPath);
		await this.saveToStorage();
	}

	/**
	 * Load states from workspaceState storage
	 */
	private loadFromStorage(): void {
		try {
			const stored = this.context.workspaceState.get<Record<string, FileState>>(STORAGE_KEY);
			if (stored) {
				const pendingPaths: string[] = [];
				for (const [key, value] of Object.entries(stored)) {
					const normalizedKey = normalizePath(key);
					// Normalize the stored state's filePath if needed
					value.filePath = normalizedKey;
					this.states.set(normalizedKey, value);
					// Collect pending files to trigger refresh after all modules are initialized
					if (value.state === 1) {
						pendingPaths.push(normalizedKey);
					}
				}
				// Defer callbacks until all modules are initialized
				if (pendingPaths.length > 0) {
					setTimeout(() => {
						// 初始化完成后触发一次刷新
						this.onStateChange?.(null);
					}, 0);
				}
			}
		} catch (error) {
			console.error(JSON.stringify({
				message: '[FileStateManager] Failed to load from storage',
				error,
			}, null, 2));
		}
	}

	/**
	 * Save states to workspaceState storage (async, waits for completion)
	 */
	private async saveToStorage(): Promise<void> {
		try {
			const record: Record<string, FileState> = {};
			for (const [key, value] of this.states) {
				record[key] = value;
			}
			await this.context.workspaceState.update(STORAGE_KEY, record);
		} catch (error) {
			console.error(JSON.stringify({
				message: '[FileStateManager] Failed to save to storage',
				error,
			}, null, 2));
		}
	}

	/**
	 * 通知状态变更，触发 UI 刷新
	 * @param filePath - 文件路径，传 null 表示通用刷新
	 */
	notifyStateChange(filePath: string | null): void {
		this.onStateChange?.(null);
	}

	dispose(): void {
		this.fileDeleteDisposable?.dispose();
	}
}