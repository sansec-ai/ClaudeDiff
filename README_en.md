# Claude Diff

[![VS Code](https://img.shields.io/badge/VS%20Code-Extension-blue.svg)](https://code.visualstudio.com/)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

English | [简体中文](README.md)

A VS Code extension that tracks file modifications made by Claude Code, providing a visual diff interface to review, accept, or reject changes with a single click.

![Demo](res/show.gif)

## Features

- **Automatic Tracking**: Automatically captures file modifications made by AI coding assistants
- **Visual Diff Comparison**: Monaco editor-based side-by-side diff view with syntax highlighting
- **One-Click Actions**: Accept or reject changes with a single click
- **Batch Processing**: Accept or reject all pending files at once
- **Sidebar Integration**: Convenient sidebar panel displaying all pending files
- **Badge Notification**: Visual indicator showing the number of pending files
- **Cross-Platform Support**: Works on Windows, macOS, and Linux

## Requirements

- VS Code 1.100.0 or higher
- [Claude Code](https://claude.com/product/claude-code) installed

## Usage

### Automatic Configuration

When the extension is activated for the first time, it will automatically:

1. Install the required Hook scripts to `~/.claude/` (`%USERPROFILE%\.claude\` on Windows)
2. Configure Claude Code's `settings.json` to enable the Hook

### Workflow

1. **Claude Code Modifies Files**: When Claude Code uses Edit/Write tools to modify files
2. **Extension Captures Changes**: The Hook logs changes to the workspace's `.claude/codediff.txt` file
3. **Sidebar Display**: CodeDiff sidebar automatically shows files pending review
4. **View Diff**: Click on a file to open the Monaco diff comparison view
5. **Accept or Reject**: Use buttons to accept (keep changes) or reject (restore original content)

## Contributing

Pull Requests are welcome!

1. Fork this repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Create a Pull Request

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

**Enjoy AI-assisted coding while maintaining full control over your code changes!**
