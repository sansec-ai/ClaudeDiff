// @ts-nocheck
'use strict';

/**
 * Monaco DiffEditor Webview Script
 * Uses Monaco's built-in diff algorithm (getLineChanges())
 * Implements hunk-level accept/reject functionality
 */

const vscode = acquireVsCodeApi();

(function () {
  // State
  let diffEditor = null;
  let originalModel = null;
  let modifiedModel = null;
  let currentHunks = [];
  let currentFilename = '';
  let originalContent = '';
  let currentContent = '';
  let hunkActionsOverlay = null;
  let currentHoveredHunk = -1;

  // ContentWidget references (set by setupHunkInteraction)
  let modifiedWidget = null;
  let originalWidget = null;

  // Flag to prevent mouse events during diff updates
  let isUpdating = false;

  // Flag to prevent loop when file change triggers refresh
  let isSyncingFromFile = false;

  // Language mapping for file extensions to Monaco language IDs
  const languageMap = {
    'js': 'javascript',
    'ts': 'typescript',
    'jsx': 'javascript',
    'tsx': 'typescript',
    'mjs': 'javascript',
    'cjs': 'javascript',
    'py': 'python',
    'rb': 'ruby',
    'java': 'java',
    'c': 'c',
    'cpp': 'cpp',
    'cc': 'cpp',
    'cxx': 'cpp',
    'h': 'c',
    'hpp': 'cpp',
    'hxx': 'cpp',
    'cs': 'csharp',
    'go': 'go',
    'rs': 'rust',
    'php': 'php',
    'swift': 'swift',
    'kt': 'kotlin',
    'kts': 'kotlin',
    'scala': 'scala',
    'html': 'html',
    'htm': 'html',
    'xml': 'xml',
    'svg': 'xml',
    'css': 'css',
    'scss': 'scss',
    'less': 'less',
    'json': 'json',
    'yaml': 'yaml',
    'yml': 'yaml',
    'md': 'markdown',
    'markdown': 'markdown',
    'sh': 'shell',
    'bash': 'shell',
    'zsh': 'shell',
    'ps1': 'powershell',
    'psm1': 'powershell',
    'sql': 'sql',
    'lua': 'lua',
    'r': 'r',
    'R': 'r',
    'dart': 'dart',
    'vue': 'html',
    'svelte': 'html',
    'dockerfile': 'dockerfile',
    'ini': 'ini',
    'cfg': 'ini',
    'conf': 'ini',
    'toml': 'ini',
    'graphql': 'graphql',
    'graphqls': 'graphql',
    'gql': 'graphql',
    'tex': 'latex',
    'sol': 'solidity',
    'proto': 'protobuf'
  };

  /**
   * Detect Monaco language from filename
   */
  function detectLanguage(filename) {
    if (!filename) return 'plaintext';
    const ext = filename.split('.').pop().toLowerCase();
    return languageMap[ext] || 'plaintext';
  }

  /**
   * Detect VS Code theme (dark or light)
   */
  function detectTheme() {
    const bgColor = getComputedStyle(document.body)
      .getPropertyValue('--vscode-editor-background')
      .trim();

    if (bgColor) {
      let r, g, b;
      if (bgColor.startsWith('#')) {
        const hex = bgColor.slice(1);
        r = parseInt(hex.substr(0, 2), 16);
        g = parseInt(hex.substr(2, 2), 16);
        b = parseInt(hex.substr(4, 2), 16);
      } else if (bgColor.startsWith('rgb')) {
        const match = bgColor.match(/(\d+)/g);
        if (match) {
          r = parseInt(match[0]);
          g = parseInt(match[1]);
          b = parseInt(match[2]);
        }
      }

      if (r !== undefined) {
        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return luminance < 0.5 ? 'vs-dark' : 'vs';
      }
    }

    return 'vs-dark';
  }

  /**
   * Initialize Monaco DiffEditor
   */
  function initMonaco() {
    const container = document.getElementById('editor-container');

    // Detect theme
    const theme = detectTheme();
    monaco.editor.setTheme(theme);

    // Create DiffEditor
    diffEditor = monaco.editor.createDiffEditor(container, {
      enableSplitViewResizing: true,
      renderSideBySide: true,
      readOnly: true,  // Make diff view read-only
      originalEditable: false,
      automaticLayout: true,
      diffCodeLens: false,
      renderOverviewRuler: true,

      // Diff rendering options - hide all revert/undo UI
      diffAlgorithm: 'advanced',
      renderIndicators: false,  // Hide revert arrows in gutter
      renderMarginRevertIcon: false,  // Hide revert icons in margin
      renderGutterMenu: false,  // Hide gutter menu (stage/revert buttons)
      diffWordWrap: 'on',

      // Editor options
      fontSize: 13,
      fontFamily: "Consolas, 'Courier New', monospace",
      lineNumbers: 'on',
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      folding: true,

      // Disable glyph margin to prevent revert icons
      glyphMargin: false,

      // Disable lightbulb (code actions / quick fix menu)
      lightbulb: { enabled: false },

      // Render line changes
      renderLineHighlight: 'all',

      // Selection
      selectOnLineNumbers: true,

      // Accessibility
      accessibilitySupport: 'auto'
    });

    // 创建 DiffEditor 后
    const originalEditor = diffEditor.getOriginalEditor();
    const modifiedEditor = diffEditor.getModifiedEditor();

    // 隐藏左侧行号
    originalEditor.updateOptions({
      lineNumbers: 'off'
    });

    // 保留右侧行号（确保开启）
    modifiedEditor.updateOptions({
      lineNumbers: 'on'
    });

    // Create hunk actions overlay
    createHunkActionsOverlay();

    // Setup mouse events for hunk interaction
    setupHunkInteraction();

    // Hide revert arrow buttons dynamically (in case CSS doesn't catch all)
    hideRevertButtons();

    // Hide loading, show editor
    document.getElementById('loading').style.display = 'none';
    container.style.display = 'block';

    // Delay sending ready message to ensure Monaco is fully initialized
    // This prevents race conditions when content is set immediately after ready
    setTimeout(() => {
      vscode.postMessage({ type: 'ready' });
    }, 50);
  }

  /**
   * HunkActionsContentWidget - Monaco ContentWidget for hunk action buttons
   * Uses ContentWidget API so buttons automatically scroll with content
   */
  class HunkActionsContentWidget {
    /**
     * @param {monaco.editor.IStandaloneCodeEditor} editor - Target editor
     * @param {string} id - Unique identifier
     */
    constructor(editor, id) {
      this.editor = editor;
      this.id = id;
      this.domNode = null;
      this.currentLine = 1;
      this.isAdded = false;
      this.shouldShow = false;  // Explicit visibility control
      this.onAcceptCallback = null;
      this.onRejectCallback = null;

      // Create DOM node
      this.createDomNode();
    }

    /**
     * Create button DOM node
     */
    createDomNode() {
      this.domNode = document.createElement('div');
      this.domNode.className = 'hunk-actions-widget';

      // Inline styles - no background container, just buttons
      this.domNode.style.cssText = `
        display: flex;
        gap: 2px;
        padding: 0;
        background: transparent;
        white-space: nowrap;
        z-index: 100;
        position: absolute;
        right: 20px;
      `;

      // Create accept button
      const acceptBtn = document.createElement('button');
      acceptBtn.className = 'hunk-action-btn accept-btn';
      acceptBtn.textContent = '接受';
      acceptBtn.style.cssText = `
        padding: 2px 6px;
        border: none;
        border-radius: 3px;
        background-color: #2ea043;
        color: #ffffff;
        cursor: pointer;
        font-size: 11px;
        font-family: var(--vscode-font-family);
        font-weight: 500;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
      `;
      acceptBtn.onmouseover = () => acceptBtn.style.backgroundColor = '#3fb950';
      acceptBtn.onmouseout = () => acceptBtn.style.backgroundColor = '#2ea043';
      acceptBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.onAcceptCallback) this.onAcceptCallback();
      };

      // Create reject button
      const rejectBtn = document.createElement('button');
      rejectBtn.className = 'hunk-action-btn reject-btn';
      rejectBtn.textContent = '拒绝';
      rejectBtn.style.cssText = `
        padding: 2px 6px;
        border: none;
        border-radius: 3px;
        background-color: #da3633;
        color: #ffffff;
        cursor: pointer;
        font-size: 11px;
        font-family: var(--vscode-font-family);
        font-weight: 500;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
      `;
      rejectBtn.onmouseover = () => rejectBtn.style.backgroundColor = '#f85149';
      rejectBtn.onmouseout = () => rejectBtn.style.backgroundColor = '#da3633';
      rejectBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.onRejectCallback) this.onRejectCallback();
      };

      this.domNode.appendChild(acceptBtn);
      this.domNode.appendChild(rejectBtn);

      // Prevent mouse events from propagating to editor
      this.domNode.onmousedown = (e) => e.stopPropagation();
      this.domNode.onmouseup = (e) => e.stopPropagation();
      this.domNode.onmousemove = (e) => e.stopPropagation();
    }

    // ============ IContentWidget interface implementation ============

    /**
     * Return unique identifier
     */
    getId() {
      return this.id;
    }

    /**
     * Return DOM node
     */
    getDomNode() {
      return this.domNode;
    }

    /**
     * Return widget position
     * Position below the line (button top aligns with line bottom)
     * Use maxColumn to anchor to the LAST visual row when line is wrapped
     * This ensures buttons appear at the true end of a hunk, not in the middle
     */
    getPosition() {
      // If widget should not show, return null to prevent Monaco from rendering it
      if (!this.shouldShow) return null;

      const model = this.editor.getModel();
      if (!model) return null;

      // Validate line number
      const lineCount = model.getLineCount();
      if (this.currentLine < 1 || this.currentLine > lineCount) {
        return null;
      }

      // KEY FIX: Use maxColumn (end of line) instead of column 1
      // Monaco maps this to the LAST visual row when word wrap is enabled
      // This ensures the widget appears below the entire wrapped line, not in the middle
      const maxColumn = model.getLineMaxColumn(this.currentLine);

      return {
        position: {
          lineNumber: this.currentLine,
          column: maxColumn  // Anchor at line end -> maps to last visual row
        },
        preference: [
          monaco.editor.ContentWidgetPositionPreference.BELOW,  // Primary: below the last visual row
          monaco.editor.ContentWidgetPositionPreference.EXACT   // Fallback for edge cases
        ]
      };
    }

    /**
     * Called after widget is rendered, adjust position to right side
     * This fixes the horizontal position to be at the right edge
     */
    afterRender(position) {
      // Check null FIRST to avoid unnecessary style changes that cause flickering
      if (position === null) {
        // Widget is not visible (off-screen or invalid position)
        // Keep it hidden to prevent layout issues
        this.domNode.style.display = 'none';
        return;
      }

      // Only set flex layout when position is valid
      this.domNode.style.display = 'flex';
      this.domNode.style.flexDirection = 'row';
      this.domNode.style.alignItems = 'center';

      // Get editor container for positioning reference
      const editorDomNode = this.editor.getDomNode();
      if (!editorDomNode) return;

      const editorLayout = this.editor.getLayoutInfo();
      const contentLeft = editorLayout.contentLeft || 0;  // Line number area width
      const contentWidth = editorLayout.contentWidth || 0;

      // Get the scroll position
      const scrollLeft = this.editor.getScrollLeft();

      // Position widget at the right edge of the editor content area
      // Use fixed right position relative to the editor container
      const rightPadding = 14;
      this.domNode.style.position = 'absolute';
      this.domNode.style.right = `${rightPadding}px`;
      this.domNode.style.left = 'auto';
      this.domNode.style.marginLeft = '0';
    }

    /**
     * Allow widget to overflow editor boundaries
     * This allows buttons to display at editor right edge
     */
    allowEditorOverflow() {
      return true;
    }

    /**
     * Suppress mouse down events from propagating to editor
     * Prevents clicking buttons from triggering editor selection
     */
    suppressMouseDown() {
      return true;
    }

    // ============ Public methods ============

    /**
     * Set callback functions
     * @param {Function} onAccept - Accept callback
     * @param {Function} onReject - Reject callback
     */
    setCallbacks(onAccept, onReject) {
      this.onAcceptCallback = onAccept;
      this.onRejectCallback = onReject;
    }

    /**
     * Show widget at specified line
     * @param {number} lineNumber - Target line number (1-based)
     */
    showAtLine(lineNumber) {
      this.currentLine = lineNumber;
      this.shouldShow = true;  // Mark as should show

      if (!this.isAdded) {
        this.editor.addContentWidget(this);
        this.isAdded = true;
      } else {
        // Re-layout to update position
        this.editor.layoutContentWidget(this);
      }

      this.domNode.style.display = 'flex';
    }

    /**
     * Hide widget
     */
    hide() {
      this.shouldShow = false;  // Mark as should not show
      if (this.isAdded) {
        this.domNode.style.display = 'none';
        // Trigger re-layout so getPosition returns null
        this.editor.layoutContentWidget(this);
      }
    }

    /**
     * Completely destroy widget
     */
    destroy() {
      if (this.isAdded) {
        this.editor.removeContentWidget(this);
        this.isAdded = false;
      }
      this.domNode = null;
    }
  }

  /**
   * Create hunk actions overlay (legacy - kept for reference)
   * Now using ContentWidget instead
   */
  function createHunkActionsOverlay() {
    // No longer needed - using ContentWidget approach
    // This function is kept for backward compatibility
  }

  /**
   * Setup mouse events for hunk interaction
   * Uses ContentWidget for buttons that scroll with content
   */
  function setupHunkInteraction() {
    const modifiedEditor = diffEditor.getModifiedEditor();
    const originalEditor = diffEditor.getOriginalEditor();

    // Create ContentWidget for each editor (assign to module-level variables)
    modifiedWidget = new HunkActionsContentWidget(
      modifiedEditor,
      'codediff.hunk-actions.modified'
    );
    originalWidget = new HunkActionsContentWidget(
      originalEditor,
      'codediff.hunk-actions.original'
    );

    let hideTimeout = null;
    let activeHunkIndex = -1;

    /**
     * Hide all widgets
     */
    function hideAllWidgets() {
      modifiedWidget.hide();
      originalWidget.hide();
      activeHunkIndex = -1;
      currentHoveredHunk = -1;
    }

    /**
     * Show widget at specified hunk position
     * @param {number} hunkIndex - Hunk index
     */
    function showWidgetAtHunk(hunkIndex) {
      if (hunkIndex < 0 || hunkIndex >= currentHunks.length) return;

      const hunk = currentHunks[hunkIndex];
      let targetWidget, lastLineNumber;

      // Always use modified editor (right side) for buttons
      // Because original editor (left side) may have very small width in some cases
      targetWidget = modifiedWidget;

      if (hunk.newLines === 0) {
        // Pure deletion: show button at the deletion point in modified editor
        // newStart is 0-based, convert to 1-based
        // For pure deletion, newStart points to where content was deleted
        lastLineNumber = hunk.newStart;  // +1 to show below the deletion point

        // Hide the other widget
        originalWidget.hide();
      } else {
        // Has new content: use modified editor
        // newStart is 0-based, convert to 1-based
        // Last line = newStart + newLines
        lastLineNumber = hunk.newStart + hunk.newLines;

        // Hide the other widget
        originalWidget.hide();
      }

      // Ensure line number is valid
      const model = modifiedEditor.getModel();
      const lineCount = model.getLineCount();
      lastLineNumber = Math.max(1, Math.min(lastLineNumber, lineCount));

      // Set callbacks for accept/reject actions
      targetWidget.setCallbacks(
        () => performAccept(hunkIndex),
        () => performReject(hunkIndex)
      );

      // Show widget at the line
      targetWidget.showAtLine(lastLineNumber);
      activeHunkIndex = hunkIndex;
      currentHoveredHunk = hunkIndex;
    }

    /**
     * Handle mouse move event
     */
    function handleMouseMove(e, findHunkFunc) {
      // Ignore mouse events during diff updates to prevent flickering
      if (isUpdating) return;

      if (!currentHunks || currentHunks.length === 0) return;

      const lineNumber = e.target.position ? e.target.position.lineNumber : null;
      if (!lineNumber) {
        if (hideTimeout) clearTimeout(hideTimeout);
        hideTimeout = setTimeout(hideAllWidgets, 200);
        return;
      }

      const hunkIndex = findHunkFunc(lineNumber);
      if (hunkIndex >= 0) {
        if (hideTimeout) {
          clearTimeout(hideTimeout);
          hideTimeout = null;
        }
        showWidgetAtHunk(hunkIndex);
      } else {
        if (hideTimeout) clearTimeout(hideTimeout);
        hideTimeout = setTimeout(hideAllWidgets, 200);
      }
    }

    // Listen for mouse move events
    modifiedEditor.onMouseMove((e) => handleMouseMove(e, findHunkForModifiedLine));
    originalEditor.onMouseMove((e) => handleMouseMove(e, findHunkForOriginalLine));

    // Keep widget visible when mouse enters it
    [modifiedWidget, originalWidget].forEach(widget => {
      widget.getDomNode().addEventListener('mouseenter', () => {
        if (hideTimeout) {
          clearTimeout(hideTimeout);
          hideTimeout = null;
        }
      });
      widget.getDomNode().addEventListener('mouseleave', () => {
        hideTimeout = setTimeout(hideAllWidgets, 200);
      });
    });
  }

  /**
   * Convert Monaco LineChanges to our Hunk format
   * Monaco's LineChange format:
   * {
   *   originalStartLineNumber: number,  // 1-based
   *   originalEndLineNumber: number,    // 0 means "no lines affected" (pure addition)
   *   modifiedStartLineNumber: number,  // 1-based
   *   modifiedEndLineNumber: number     // 0 means "no lines affected" (pure deletion)
   * }
   */
  function computeHunksFromLineChanges() {
    if (!diffEditor) return [];

    const lineChanges = diffEditor.getLineChanges();
    if (!lineChanges || lineChanges.length === 0) return [];

    const hunks = [];

    for (const change of lineChanges) {
      // Determine if this is pure addition or pure deletion
      const isPureAdd = change.originalEndLineNumber === 0;
      const isPureDelete = change.modifiedEndLineNumber === 0;

      // Calculate old (original file) range
      let oldStart, oldLines;
      if (isPureAdd) {
        // Pure addition: insert AFTER originalStartLineNumber
        // For 0-based array, this means insert at index = originalStartLineNumber
        oldStart = change.originalStartLineNumber;
        oldLines = 0;
      } else {
        // Modification or deletion: replace lines from originalStartLineNumber to originalEndLineNumber
        oldStart = change.originalStartLineNumber - 1;  // Convert to 0-based
        oldLines = change.originalEndLineNumber - change.originalStartLineNumber + 1;
      }

      // Calculate new (modified file) range
      let newStart, newLines;
      if (isPureDelete) {
        // Pure deletion: content was removed at modifiedStartLineNumber
        // For 0-based array, this points to the position where deletion occurred
        newStart = change.modifiedStartLineNumber;
        newLines = 0;
      } else {
        // Modification or addition: content from modifiedStartLineNumber to modifiedEndLineNumber
        newStart = change.modifiedStartLineNumber - 1;  // Convert to 0-based
        newLines = change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1;
      }

      hunks.push({
        oldStart: oldStart,
        oldLines: oldLines,
        newStart: newStart,
        newLines: newLines,
        // Store original Monaco change for reference
        _monacoChange: change
      });
    }

    return hunks;
  }

  /**
   * Find hunk index for a given modified line number
   * For pure deletions, check if mouse is near the deletion point
   */
  function findHunkForModifiedLine(lineNumber) {
    const line = lineNumber - 1; // Convert to 0-based

    for (let i = 0; i < currentHunks.length; i++) {
      const hunk = currentHunks[i];
      if (hunk.newLines > 0) {
        // Normal case: check if line is within the modified range
        const start = hunk.newStart;
        const end = hunk.newStart + hunk.newLines;
        if (line >= start && line < end) {
          return i;
        }
      } else {
        // Pure deletion: check if mouse is at or near the deletion point
        // newStart points to the position where content was deleted
        // We check if the mouse is on the line just before or at the deletion point
        const deletePoint = hunk.newStart;
        if (line >= deletePoint - 1 && line <= deletePoint) {
          return i;
        }
      }
    }
    return -1;
  }

  /**
   * Find hunk index for a given original line number
   * For pure additions, check if mouse is near the insertion point
   */
  function findHunkForOriginalLine(lineNumber) {
    const line = lineNumber - 1; // Convert to 0-based

    for (let i = 0; i < currentHunks.length; i++) {
      const hunk = currentHunks[i];
      if (hunk.oldLines > 0) {
        // Normal case: check if line is within the original range
        const start = hunk.oldStart;
        const end = hunk.oldStart + hunk.oldLines;
        if (line >= start && line < end) {
          return i;
        }
      } else {
        // Pure addition: check if mouse is at or near the insertion point
        // oldStart points to the position where content was inserted
        // For additions at end of file, check if mouse is on the last line or after
        const insertPoint = hunk.oldStart;
        if (line >= insertPoint - 1 && line <= insertPoint) {
          return i;
        }
      }
    }
    return -1;
  }

  /**
   * Show hunk action buttons at the end of the hunk
   */
  function showHunkActionsAtHunkEnd(hunkIndex) {
    if (!hunkActionsOverlay || hunkIndex < 0 || hunkIndex >= currentHunks.length) return;

    const hunk = currentHunks[hunkIndex];
    const containerRect = document.querySelector('.editor-container').getBoundingClientRect();

    let targetEditor, lastLineNumber;

    if (hunk.newLines === 0) {
      // Pure deletion: use original editor where deleted content is visible
      targetEditor = diffEditor.getOriginalEditor();
      // oldStart is 0-based, convert to 1-based for Monaco API
      // Last line of deleted block = oldStart + oldLines (1-based)
      lastLineNumber = hunk.oldStart + hunk.oldLines;
    } else {
      // Has new content: use modified editor
      targetEditor = diffEditor.getModifiedEditor();
      // newStart is 0-based, convert to 1-based
      // Last line = newStart + newLines (1-based)
      lastLineNumber = hunk.newStart + hunk.newLines;
    }

    // Ensure line number is valid
    const lineCount = targetEditor.getModel().getLineCount();
    if (lastLineNumber > lineCount) {
      lastLineNumber = lineCount;
    }
    if (lastLineNumber < 1) {
      lastLineNumber = 1;
    }

    // Get the position
    const lineTop = targetEditor.getTopForLineNumber(lastLineNumber);
    const lineHeight = targetEditor.getOption(monaco.editor.EditorOption.lineHeight);
    const editorTop = targetEditor.getDomNode().getBoundingClientRect().top - containerRect.top;

    // Position: button top edge aligns with hunk last line bottom edge
    const topPosition = editorTop + lineTop + lineHeight;

    hunkActionsOverlay.classList.add('visible');
    hunkActionsOverlay.style.top = `${topPosition}px`;
    hunkActionsOverlay.style.right = '20px';
  }

  /**
   * Hide hunk action buttons
   * Uses ContentWidget.hide() to properly hide the widgets
   */
  function hideHunkActions() {
    // Hide ContentWidgets (the current implementation)
    if (modifiedWidget) modifiedWidget.hide();
    if (originalWidget) originalWidget.hide();
    // Legacy overlay support (kept for backward compatibility)
    if (hunkActionsOverlay) {
      hunkActionsOverlay.classList.remove('visible');
    }
    currentHoveredHunk = -1;
  }

  /**
   * Set diff content in editor
   */
  function setDiffContent(filename, original, current) {
    // Set flag to prevent edit sync during content load
    isSyncingFromFile = true;

    currentFilename = filename;
    originalContent = original;
    currentContent = current;
    // Hide loading indicator
    document.getElementById('loading').style.display = 'none';

    // Check if diffEditor is ready
    if (!diffEditor) {
      console.error('[diff.monaco.js] diffEditor not initialized yet!');
      isSyncingFromFile = false;
      return;
    }

    const language = detectLanguage(filename);

    // 保存滚动位置
    let scrollTop = 0;
    let scrollLeft = 0;
    const modifiedEditor = diffEditor.getModifiedEditor();
    if (modifiedEditor) {
      scrollTop = modifiedEditor.getScrollTop();
      scrollLeft = modifiedEditor.getScrollLeft();
    }

    // Save old models reference for later disposal
    const oldOriginalModel = originalModel;
    const oldModifiedModel = modifiedModel;

    // Create new models FIRST
    originalModel = monaco.editor.createModel(original, language);
    modifiedModel = monaco.editor.createModel(current, language);

    // Set models to diff editor
    diffEditor.setModel({
      original: originalModel,
      modified: modifiedModel
    });

    // Dispose old models AFTER setting new ones
    if (oldOriginalModel) {
      oldOriginalModel.dispose();
    }
    if (oldModifiedModel) {
      oldModifiedModel.dispose();
    }

    // 等待 Monaco diff 计算完成后再恢复滚动位置
    // 使用 onDidUpdateDiff 事件监听，而不是固定延时
    let retryCountForScroll = 0;
    const maxRetriesForScroll = 20;
    const scrollRetryDelay = 30;

    function restoreScrollPosition() {
      retryCountForScroll++;
      const lineChanges = diffEditor.getLineChanges();
      // 当 lineChanges 不为 null 时，表示 Monaco 已完成 diff 计算
      if (lineChanges !== null) {
        // 再等待一帧确保渲染完成
        requestAnimationFrame(() => {
          if (modifiedEditor) {
            modifiedEditor.setScrollTop(scrollTop);
            modifiedEditor.setScrollLeft(scrollLeft);
          }
        });
      } else if (retryCountForScroll < maxRetriesForScroll) {
        setTimeout(restoreScrollPosition, scrollRetryDelay);
      } else {
        // 超时后仍尝试恢复
        if (modifiedEditor) {
          modifiedEditor.setScrollTop(scrollTop);
          modifiedEditor.setScrollLeft(scrollLeft);
        }
      }
    }
    setTimeout(restoreScrollPosition, 0);

    // Clear the syncing flag after a short delay
    setTimeout(() => {
      isSyncingFromFile = false;
    }, 100);

    // Compute hunks after Monaco's diff computation is complete
    // Use onDidUpdateDiff event to ensure diff is ready
    computeHunksWithRetry(0);
  }

  /**
   * Compute hunks with retry mechanism for timing reliability
   * Monaco's getLineChanges() may return empty on first call
   */
  function computeHunksWithRetry(retryCount) {
    const MAX_RETRIES = 10;
    const RETRY_DELAY = 100;

    // Try to get line changes
    const lineChanges = diffEditor.getLineChanges();

    // Check if we have valid diff results
    // Note: lineChanges can be null (not ready) or empty array (no diff)
    if (lineChanges !== null) {
      // Monaco has computed the diff (may be empty if no differences)
      currentHunks = computeHunksFromLineChanges();
      if (!currentHunks || currentHunks.length === 0) {
        document.getElementById('editor-container').style.display = 'none';
        document.getElementById('no-diff').style.display = 'flex';
        isUpdating = false;  // Clear updating flag
        return;
      }

      document.getElementById('editor-container').style.display = 'block';
      document.getElementById('no-diff').style.display = 'none';

      // Auto-scroll removed: do not scroll to first diff
      isUpdating = false;  // Clear updating flag
      return;
    }

    // lineChanges is null, Monaco hasn't computed diff yet
    if (retryCount < MAX_RETRIES) {
      setTimeout(() => {
        computeHunksWithRetry(retryCount + 1);
      }, RETRY_DELAY);
    } else {
      // Max retries reached, assume no diff
      currentHunks = [];
      document.getElementById('editor-container').style.display = 'none';
      document.getElementById('no-diff').style.display = 'flex';
      isUpdating = false;  // Clear updating flag
    }
  }

  /**
   * Perform accept operation:
   * Accept the changes in this hunk - update original to match current
   */
  function performAccept(hunkIndex) {
    if (hunkIndex < 0 || hunkIndex >= currentHunks.length) return;

    hideHunkActions();
    const hunk = currentHunks[hunkIndex];

    // IMPORTANT: Use currentContent's line ending for consistency
    // This ensures newOriginal will match currentContent when all hunks are accepted
    const lineEnding = detectLineEnding(currentContent);

    // Split both files using the SAME line ending
    const originalLines = originalContent.split(/\r?\n/);
    const currentLines = currentContent.split(/\r?\n/);

    // Get the new content from current file for this hunk
    // For pure deletion (newLines = 0), this returns empty array
    const newContentLines = currentLines.slice(hunk.newStart, hunk.newStart + hunk.newLines);

    // Clamp oldStart to valid range for splice operation
    // - For empty original file, oldStart should be 0
    // - For additions at end, oldStart might exceed array length
    let oldStart = hunk.oldStart;
    if (originalLines.length === 0) {
      oldStart = 0;
    } else if (oldStart > originalLines.length) {
      oldStart = originalLines.length;
    }

    // Replace the old content in original with new content
    // splice(start, deleteCount, ...items) will:
    // - Delete oldLines items starting from oldStart
    // - Insert newContentLines at that position
    const newOriginalLines = [...originalLines];
    newOriginalLines.splice(oldStart, hunk.oldLines, ...newContentLines);

    // Use currentContent's line ending to ensure consistency
    const newOriginal = newOriginalLines.join(lineEnding);
    // 检查换行符差异
    const newOriginalLineEndings = (newOriginal.match(/\r\n|\n/g) || []).reduce((acc, e) => {
      acc[e === '\r\n' ? 'CRLF' : 'LF'] = (acc[e === '\r\n' ? 'CRLF' : 'LF'] || 0) + 1;
      return acc;
    }, {});
    const currentLineEndings = (currentContent.match(/\r\n|\n/g) || []).reduce((acc, e) => {
      acc[e === '\r\n' ? 'CRLF' : 'LF'] = (acc[e === '\r\n' ? 'CRLF' : 'LF'] || 0) + 1;
      return acc;
    }, {});
    // 如果不相等，找出第一个差异位置
    if (newOriginal !== currentContent) {
      for (let i = 0; i < Math.max(newOriginal.length, currentContent.length); i++) {
        if (newOriginal[i] !== currentContent[i]) {
          break;
        }
      }
    }
    // Send to extension
    vscode.postMessage({
      type: 'accept',
      newOriginal: newOriginal,
      newCurrent: currentContent
    });
  }

  /**
   * Perform reject operation:
   * Reject the changes in this hunk - restore original content to current
   */
  function performReject(hunkIndex) {
    if (hunkIndex < 0 || hunkIndex >= currentHunks.length) return;

    hideHunkActions();
    const hunk = currentHunks[hunkIndex];
    const lineEnding = detectLineEnding(currentContent);

    // Split both files using regex to handle any line ending
    const originalLines = originalContent.split(/\r?\n/);
    const currentLines = currentContent.split(/\r?\n/);

    // Get the original content for this hunk
    // For pure addition (oldLines = 0), this returns empty array
    const originalContentLines = originalLines.slice(hunk.oldStart, hunk.oldStart + hunk.oldLines);

    // Clamp newStart to valid range for splice operation
    let newStart = hunk.newStart;
    if (currentLines.length === 0) {
      newStart = 0;
    } else if (newStart > currentLines.length) {
      newStart = currentLines.length;
    }

    // Replace the new content in current with old content
    // splice(start, deleteCount, ...items) will:
    // - Delete newLines items starting from newStart
    // - Insert originalContentLines at that position
    const newCurrentLines = [...currentLines];
    newCurrentLines.splice(newStart, hunk.newLines, ...originalContentLines);

    // Use currentContent's line ending to ensure consistency
    const newCurrent = newCurrentLines.join(lineEnding);

    // Send to extension
    vscode.postMessage({
      type: 'reject',
      newOriginal: originalContent,
      newCurrent: newCurrent
    });
  }

  /**
   * Detect line ending from content
   */
  function detectLineEnding(content) {
    if (content.includes('\r\n')) return '\r\n';
    if (content.includes('\n')) return '\n';
    return '\n'; // Default to LF
  }

  /**
   * Refresh diff after operation
   */
  function refreshDiff(original, current) {
    // Set flags to prevent edit sync loop
    isUpdating = true;
    isSyncingFromFile = true;

    // Hide widgets first to prevent flickering during diff recomputation
    hideHunkActions();

    originalContent = original;
    currentContent = current;

    if (!diffEditor) return;

    // 保存滚动位置
    let scrollTop = 0;
    let scrollLeft = 0;
    const modifiedEditor = diffEditor.getModifiedEditor();
    if (modifiedEditor) {
      scrollTop = modifiedEditor.getScrollTop();
      scrollLeft = modifiedEditor.getScrollLeft();
    }

    // Update model contents
    if (originalModel) {
      originalModel.setValue(original);
    }
    if (modifiedModel) {
      modifiedModel.setValue(current);
    }

    // 等待 Monaco diff 计算完成后再恢复滚动位置
    let retryCountForScroll = 0;
    const maxRetriesForScroll = 20;
    const scrollRetryDelay = 30;

    function restoreScrollPosition() {
      retryCountForScroll++;
      const lineChanges = diffEditor.getLineChanges();
      if (lineChanges !== null) {
        requestAnimationFrame(() => {
          if (modifiedEditor) {
            modifiedEditor.setScrollTop(scrollTop);
            modifiedEditor.setScrollLeft(scrollLeft);
          }
        });
      } else if (retryCountForScroll < maxRetriesForScroll) {
        setTimeout(restoreScrollPosition, scrollRetryDelay);
      } else {
        if (modifiedEditor) {
          modifiedEditor.setScrollTop(scrollTop);
          modifiedEditor.setScrollLeft(scrollLeft);
        }
      }
    }
    setTimeout(restoreScrollPosition, 0);

    // Clear the syncing flag after a short delay
    setTimeout(() => {
      isSyncingFromFile = false;
    }, 100);

    // Recompute hunks with retry mechanism
    computeHunksWithRetry(0);
  }

  // Listen for messages from the extension
  window.addEventListener('message', (event) => {
    const message = event.data;

    switch (message.type) {
      case 'init':
      case 'update':
        setDiffContent(
          message.filename,
          message.original,
          message.current
        );
        break;

      case 'refresh':
        refreshDiff(
          message.original,
          message.current
        );
        break;

      case 'error':
        document.getElementById('loading').innerHTML = `
          <div class="loading-text" style="color: var(--vscode-errorForeground);">
            错误: ${escapeHtml(message.error)}
          </div>
        `;
        break;
    }
  });

  /**
   * Escape HTML to prevent XSS
   */
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /**
   * Hide revert arrow buttons in diff editor
   * Uses MutationObserver to catch dynamically added buttons
   */
  function hideRevertButtons() {
    // Helper function to hide arrow buttons and glyph margin
    const hideArrows = () => {
      // Selectors for arrow icons and revert buttons
      const iconSelectors = [
        '.codicon-arrow-left',
        '.codicon-arrow-right',
        '.revert-button',
        '.diff-revert-button',
        '.gutter-widget',
        // Lightbulb / code action selectors
        '.lightbulb-glyph',
        '.codicon-lightbulb',
        '.codicon-lightbulb-autofix',
        '.gutter-lightbulb'
      ];

      iconSelectors.forEach(selector => {
        const buttons = document.querySelectorAll(`.monaco-diff-editor ${selector}, .monaco-editor ${selector}`);
        buttons.forEach(btn => {
          btn.style.display = 'none';
          btn.style.visibility = 'hidden';
          btn.style.opacity = '0';
          btn.remove();
        });
      });

      // Hide glyph margin elements completely
      const glyphMarginSelectors = [
        '.monaco-diff-editor .glyph-margin',
        '.monaco-diff-editor .gpmg',
        '.monaco-diff-editor .glyph-margin-widget',
        '.monaco-diff-editor .cgmr',
        '.monaco-diff-editor .cgmg'
      ];

      glyphMarginSelectors.forEach(selector => {
        const elements = document.querySelectorAll(selector);
        elements.forEach(el => {
          el.style.display = 'none';
          el.style.width = '0';
          el.style.padding = '0';
          el.style.margin = '0';
        });
      });
    };

    // Initial hide
    hideArrows();

    // Use MutationObserver to catch dynamically added buttons
    const observer = new MutationObserver((mutations) => {
      hideArrows();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Also hide on a timer for the first few seconds (catches late renders)
    let count = 0;
    const interval = setInterval(() => {
      hideArrows();
      count++;
      if (count > 30) { // 3 seconds
        clearInterval(interval);
      }
    }, 100);
  }

  // Expose initMonaco to window for loader callback
  window.initMonaco = initMonaco;
})();
