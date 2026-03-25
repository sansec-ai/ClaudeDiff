import * as vscode from 'vscode';
import { FileStateManager } from './fileStateManager';
import { ToolEditEvent, LogEntry } from '../types';

export class LogWatcher {
	private fileSystemWatcher: vscode.FileSystemWatcher | null = null;
	private lastPosition: number = 0;
	private context: vscode.ExtensionContext;
	private stateManager: FileStateManager;
	private readonly LAST_POSITION_KEY = 'codediff.lastPosition';
	// Daily cleanup configuration
	private readonly CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours in milliseconds
	private readonly LAST_CLEANUP_KEY = 'codediff.lastCleanupTime';
	private pendingCleanup: boolean = false;

	constructor(context: vscode.ExtensionContext, stateManager: FileStateManager) {
		this.context = context;
		this.stateManager = stateManager;
		// Load lastPosition from persistent storage
		this.lastPosition = this.context.workspaceState.get<number>(this.LAST_POSITION_KEY, 0);
	}

	/**
	 * Detect the line ending format used by a file
	 * Returns '\r\n' for CRLF or '\n' for LF
	 */
	private async detectLineEnding(filePath: string): Promise<'\r\n' | '\n'> {
		try {
			const uri = vscode.Uri.file(filePath);
			const data = await vscode.workspace.fs.readFile(uri);
			const content = Buffer.from(data).toString('utf8');

			// Check if there are any line breaks in the file
			if (!content.includes('\n')) {
				// No line breaks, use default configuration
				return this.getDefaultLineEnding();
			}

			// Sample the first 1000 characters to determine the predominant line ending
			const sample = content.substring(0, 1000);
			const crlfCount = (sample.match(/\r\n/g) || []).length;
			const lfCount = (sample.match(/(?<!\r)\n/g) || []).length;

			// Use the predominant line ending; if equal, prefer CRLF on Windows
			if (crlfCount > lfCount) {
				return '\r\n';
			} else if (lfCount > crlfCount) {
				return '\n';
			} else {
				// Equal or no clear preference, use platform default
				return this.getDefaultLineEnding();
			}
		} catch (error) {
			// File doesn't exist or can't be read, use default configuration
			return this.getDefaultLineEnding();
		}
	}

	/**
	 * Get the default line ending for the workspace/platform
	 */
	private getDefaultLineEnding(): '\r\n' | '\n' {
		const config = vscode.workspace.getConfiguration('files');
		const eol = config.get<string>('eol');
		if (eol === '\r\n') return '\r\n';

		// Platform default: CRLF on Windows, LF on others
		return process.platform === 'win32' ? '\r\n' : '\n';
	}

	/**
	 * Start watching the log file
	 */
	start(): void {
		const pattern = '**/.claude/codediff.txt';
		this.fileSystemWatcher = vscode.workspace.createFileSystemWatcher(pattern);

		// Handle existing file content on startup
		this.fileSystemWatcher.onDidCreate(async (uri) => {
			// Wait for file to be fully written before processing
			await this.waitForFileStable(uri.fsPath);

			// Check if cleanup is needed when file is created
			if (this.shouldCleanup()) {
				this.pendingCleanup = true;
			}

			await this.processNewContent(uri.fsPath, true);

			// Handle pending cleanup after processing current content
			await this.handlePendingCleanup(uri.fsPath);
		});

		this.fileSystemWatcher.onDidChange(async (uri) => {
			await this.waitForFileStable(uri.fsPath);
			await this.processNewContent(uri.fsPath, false);
		});

		this.fileSystemWatcher.onDidDelete(() => {
			// File deleted - nothing to do, state persists
		});

		this.context.subscriptions.push(this.fileSystemWatcher);

		// Also check for existing file on activation
		this.checkExistingFile();
	}

	/**
	 * Wait for file content to stabilize before processing
	 * This handles the race condition where file might be created but not fully written
	 */
	private async waitForFileStable(filePath: string, maxWaitMs = 5000): Promise<boolean> {
		const uri = vscode.Uri.file(filePath);
		let lastSize = -1;
		const startTime = Date.now();

		while (Date.now() - startTime < maxWaitMs) {
			try {
				const stat = await vscode.workspace.fs.stat(uri);
				const data = await vscode.workspace.fs.readFile(uri);
				const contentStr = Buffer.from(data).toString('utf8');

				// Check if file has content and size is stable
				if (contentStr.trim().length > 0 && stat.size === lastSize) {
					return true; // File content is stable
				}
				lastSize = stat.size;
			} catch {
				// File might not be ready yet, continue waiting
			}

			// Wait 50ms before retry
			await new Promise(resolve => setTimeout(resolve, 50));
		}

		return false; // Timed out, proceed anyway
	}

	/**
	 * Stop watching
	 */
	stop(): void {
		if (this.fileSystemWatcher) {
			this.fileSystemWatcher.dispose();
			this.fileSystemWatcher = null;
		}
	}

	/**
	 * Check if there's an existing log file and process it
	 */
	private async checkExistingFile(): Promise<void> {
		const workspaceFolders = vscode.workspace.workspaceFolders;

		if (!workspaceFolders || workspaceFolders.length === 0) {
			return;
		}

		const root = workspaceFolders[0].uri;
		const logPath = vscode.Uri.joinPath(root, '.claude', 'codediff.txt').fsPath;

		// Check if daily cleanup should be performed
		if (this.shouldCleanup()) {
			this.pendingCleanup = true;
		}

		try {
			await this.processNewContent(logPath, true);
			// Handle pending cleanup after processing current content
			await this.handlePendingCleanup(logPath);
		} catch {

		}
	}

	/**
	 * Process new content from the log file
	 */
	private async processNewContent(filePath: string, isInitialLoad: boolean): Promise<void> {
		try {
			const uri = vscode.Uri.file(filePath);
			const data = await vscode.workspace.fs.readFile(uri);
			const rawSize = data.byteLength;

			// Convert to string, strip BOM for parsing
			let content = Buffer.from(data).toString('utf8');
			// Strip UTF-8 BOM if present (EF BB BF)
			const bomRegex = /^[\uFEFF\u00EF\u00BB\u00BF]/;
			content = content.replace(bomRegex, '');

			if (isInitialLoad) {
				// Check if file was truncated/recreated (rawSize < lastPosition)
				// This means the file has been cleared and new content added
				if (this.lastPosition > 0 && rawSize < this.lastPosition) {
					this.lastPosition = 0;
				}

				// Initial load: only process full file if lastPosition is 0 (truly first time)
				// If lastPosition > 0, treat as incremental read to avoid re-processing old entries
				if (this.lastPosition === 0) {
					// Truly first load, process entire file
					if (!content.trim()) {
						// Empty file, just set position to 0
						this.lastPosition = 0;
						this.saveLastPosition();
						return;
					}

					// Parse all entries from the file
					const lines = content.split(/\r?\n/);
					for (const line of lines) {
						if (line.trim()) {
							try {
								const entry = JSON.parse(line) as LogEntry;
								this.processEntry(entry);
							} catch (e) {
								console.warn('[LogWatcher] Failed to parse log line:', line.substring(0, 100), e);
							}
						}
					}

					// Save raw byte length for accurate position tracking
					this.lastPosition = rawSize;
					this.saveLastPosition();
				} else {
					// lastPosition > 0 means we've processed this file before
					// Treat as incremental read (same logic as non-initial load)
					let newContent: string;
					if (rawSize >= this.lastPosition) {
						const newBuffer = data.slice(this.lastPosition);
						newContent = Buffer.from(newBuffer).toString('utf8').replace(bomRegex, '');
					} else {
						newContent = '';
					}

					if (newContent.trim()) {
						const lines = newContent.split(/\r?\n/);
						for (const line of lines) {
							if (line.trim()) {
								try {
									const entry = JSON.parse(line) as LogEntry;
									this.processEntry(entry);
								} catch (e) {
									console.warn('[LogWatcher] Failed to parse log line:', line.substring(0, 100), e);
								}
							}
						}
					}

					// Update position
					this.lastPosition = rawSize;
					this.saveLastPosition();
				}
				return;
			}

			if (rawSize < this.lastPosition) {
				this.lastPosition = 0;
			}

			let newContent = '';

			if (rawSize > this.lastPosition) {
				const newBuffer = data.slice(this.lastPosition);
				newContent = Buffer.from(newBuffer).toString('utf8').replace(bomRegex, '');
			}

			if (!newContent.trim()) {
				return;
			}

			// Parse and emit events
			const lines = newContent.split(/\r?\n/);
			for (const line of lines) {
				if (line.trim()) {
					try {
						const entry = JSON.parse(line) as LogEntry;
						this.processEntry(entry);
					} catch (e) {
						console.warn('[LogWatcher] Failed to parse log line:', line.substring(0, 100), e);
					}
				}
			}

			// Update position using raw byte length
			this.lastPosition = rawSize;
			this.saveLastPosition();
		} catch (error) {
			console.error('[LogWatcher] Error reading log file:', error);
		}
	}

	/**
	 * Save lastPosition to persistent storage
	 */
	private saveLastPosition(): void {
		this.context.workspaceState.update(this.LAST_POSITION_KEY, this.lastPosition);
	}
	/**
	 * Check if daily cleanup should be performed
	 */
	private shouldCleanup(): boolean {
		const lastCleanupTime = this.context.workspaceState.get<number>(this.LAST_CLEANUP_KEY, 0);
		const now = Date.now();
		return (now - lastCleanupTime) >= this.CLEANUP_INTERVAL_MS;
	}

	/**
	 * Perform daily cleanup of the log file
	 * Clears the file content and resets lastPosition to ensure safe incremental reading
	 */
	private async performCleanup(logPath: string): Promise<void> {
		try {

			// Clear the log file content
			const uri = vscode.Uri.file(logPath);
			await vscode.workspace.fs.writeFile(uri, Buffer.from(''));

			// Reset lastPosition to 0 for clean incremental reading
			this.lastPosition = 0;
			this.saveLastPosition();

			// Update last cleanup time
			this.context.workspaceState.update(this.LAST_CLEANUP_KEY, Date.now());
		} catch (error) {
			console.error('[LogWatcher] Cleanup failed:', error);
		}
	}

	/**
	 * Check if cleanup is pending and perform it when file stabilizes
	 */
	private async handlePendingCleanup(logPath: string): Promise<void> {
		if (this.pendingCleanup && this.shouldCleanup()) {
			// Wait for file to stabilize before cleanup
			await this.waitForFileStable(logPath, 10000); // Longer wait for cleanup
			await this.performCleanup(logPath);
			this.pendingCleanup = false;
		}
	}

	/**
	 * Process a single log entry
	 */
	private async processEntry(entry: LogEntry): Promise<void> {
		// Only care about entries with tool_response.originalFile
		if (!entry.tool_response?.filePath) {
			return;
		}

		// Only process Edit/Write tool calls
		const toolName = entry.tool_name?.toLowerCase();
		if (toolName !== 'edit' && toolName !== 'write') {
			return;
		}

		// Detect line ending format used by the target file
		const lineEnding = await this.detectLineEnding(entry.tool_response.filePath);

		// Handle originalFile: null for new files, otherwise convert line endings
		const originalFileRaw = entry.tool_response.originalFile;

		// For new files (Write tool), originalFile is null
		if (originalFileRaw === null) {
			// Keep as null for new files
			const event: ToolEditEvent = {
				type: 'TOOL_EDIT',
				filePath: entry.tool_response.filePath,
				originalFile: null,
				timestamp: entry.timestamp,
			};

			// Check if file is already being tracked (has state = Pending)
			const currentState = this.stateManager.getState(entry.tool_response.filePath);

			if (currentState) {
				// Already being tracked (Pending), just focus sidebar

				await vscode.commands.executeCommand('workbench.view.extension.claudediff-sidebar');
				return;
			}

			await this.stateManager.handleToolEdit(event);

			// Focus sidebar to show the pending file
			await vscode.commands.executeCommand('workbench.view.extension.claudediff-sidebar');
			return;
		}

		// Convert originalFile to match the target file's line ending format
		let originalFile = originalFileRaw;
		if (lineEnding === '\r\n') {
			// Convert to CRLF: replace all \n (that are not already preceded by \r) with \r\n
			originalFile = originalFile.replace(/(?<!\r)\n/g, '\r\n');
		} else {
			// Convert to LF: replace all \r\n with \n
			originalFile = originalFile.replace(/\r\n/g, '\n');
		}

		// Check if file is already being tracked (has state = Pending)
		const currentState = this.stateManager.getState(entry.tool_response.filePath);
		if (currentState) {
			// Already being tracked (Pending), just focus sidebar
			await vscode.commands.executeCommand('workbench.view.extension.claudediff-sidebar');
			return;
		}

		const event: ToolEditEvent = {
			type: 'TOOL_EDIT',
			filePath: entry.tool_response.filePath,
			originalFile,
			timestamp: entry.timestamp,
		};

		// 等待 handleToolEdit 完成，确保状态更新后再聚焦侧边栏
		await this.stateManager.handleToolEdit(event);

		// Focus sidebar to show the pending file
		await vscode.commands.executeCommand('workbench.view.extension.claudediff-sidebar');
	}
}