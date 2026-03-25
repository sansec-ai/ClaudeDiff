// @ts-nocheck
'use strict';

const vscode = acquireVsCodeApi();

(function() {
	const fileList = document.getElementById('file-list');
	const headerEl = document.getElementById('header');
	const emptyState = document.getElementById('empty-state');

	function escapeHtml(text) {
		// First escape backslashes to prevent \c, \t, etc. being interpreted
		// Then escape HTML special characters
		return text
			.replace(/\\/g, '\\\\')
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#039;');
	}

	function renderFiles(files, totalCount) {
		if (!files || files.length === 0) {
			fileList.innerHTML = '';
			emptyState.style.display = 'block';
			if (headerEl) {
				headerEl.style.display = 'none';
			}
			return;
		}

		emptyState.style.display = 'none';

		// Render header with file count
		if (headerEl) {
			headerEl.style.display = 'flex';
			const countEl = headerEl.querySelector('.file-count');
			const actionsEl = headerEl.querySelector('.header-actions');
			if (countEl) {
				countEl.textContent = `共 ${totalCount} 个文件`;
			}
			if (actionsEl) {
				actionsEl.innerHTML = `
					<button class="header-btn accept" onclick="event.stopPropagation(); acceptAllFiles()">
						<span>✓</span> 接受全部
					</button>
					<button class="header-btn reject" onclick="event.stopPropagation(); rejectAllFiles()">
						<span>✗</span> 拒绝全部
					</button>
				`;
			}
		}

		fileList.innerHTML = '';

		for (const file of files) {
			const li = document.createElement('li');
			li.className = 'file-item';
			li.onclick = () => openDiff(file.filePath);

			// Build stat display
			let statsHtml = '';
			if (file.stats && (file.stats.added > 0 || file.stats.removed > 0)) {
				if (file.stats.added > 0) {
					statsHtml += `<span class="stat-added">+${file.stats.added}</span>`;
				}
				if (file.stats.removed > 0) {
					statsHtml += `<span class="stat-removed">-${file.stats.removed}</span>`;
				}
			}

			li.innerHTML = `
				<div class="file-header">
					<span class="file-icon">📄</span>
					<span class="file-name">${escapeHtml(file.baseName)}</span>
					<div class="action-buttons">
						<button class="action-btn accept" onclick="event.stopPropagation(); acceptAll('${escapeHtml(file.filePath)}')">
							✓
						</button>
						<button class="action-btn reject" onclick="event.stopPropagation(); rejectAll('${escapeHtml(file.filePath)}')">
							✗
						</button>
					</div>
				</div>
				<div class="file-path">${escapeHtml(file.dirName)}</div>
				${statsHtml ? `<div class="diff-stats">${statsHtml}</div>` : ''}
			`;

			fileList.appendChild(li);
		}
	}

	function openDiff(filePath) {
		vscode.postMessage({
			type: 'openDiff',
			filePath: filePath
		});
	}

	window.openDiff = openDiff;

	window.acceptAll = function(filePath) {
		vscode.postMessage({
			type: 'acceptAll',
			filePath: filePath
		});
	};

	window.rejectAll = function(filePath) {
		vscode.postMessage({
			type: 'rejectAll',
			filePath: filePath
		});
	};

	window.acceptAllFiles = function() {
		vscode.postMessage({
			type: 'acceptAllFiles'
		});
	};

	window.rejectAllFiles = function() {
		vscode.postMessage({
			type: 'rejectAllFiles'
		});
	};

	// Listen for messages from the extension
	window.addEventListener('message', function(event) {
		const message = event.data;

		switch (message.type) {
			case 'update':
				renderFiles(message.files, message.totalCount || message.files?.length || 0);
				break;
		}
	});

	// Notify extension that webview is ready
	vscode.postMessage({
		type: 'ready'
	});
})();