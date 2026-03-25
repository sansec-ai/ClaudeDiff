/**
 * Diff utility functions for the CodeDiff extension
 * Simplified version - no longer uses external diff library
 * Webview uses Monaco's built-in diff algorithm
 */

import * as Diff from 'diff';

/**
 * Diff statistics result
 */
export interface DiffStats {
	added: number;
	removed: number;
}

/**
 * Check if there are any differences between two strings.
 */
export function hasDiff(original: string, current: string): boolean {
	return original !== current;
}

/**
 * Compute diff statistics (added/removed line counts)
 * Uses the 'diff' npm package which implements Myers diff algorithm
 * Results should match Monaco's diff editor line counts
 *
 * @param original Original content
 * @param current Current/modified content
 * @returns Object with added and removed line counts
 */
export function computeDiffStats(original: string, current: string): DiffStats {
	// Handle empty content edge cases
	if (!original && !current) {
		return { added: 0, removed: 0 };
	}
	if (!original) {
		// All lines are additions
		const lines = current.split(/\r?\n/);
		// If content ends with newline, the last empty string shouldn't count
		const count = current.endsWith('\n') ? lines.length - 1 : lines.length;
		return { added: Math.max(0, count), removed: 0 };
	}
	if (!current) {
		// All lines are removals
		const lines = original.split(/\r?\n/);
		const count = original.endsWith('\n') ? lines.length - 1 : lines.length;
		return { added: 0, removed: Math.max(0, count) };
	}

	// Use diffLines for line-level diff
	const diffResult = Diff.diffLines(original, current, { stripTrailingCr: true, ignoreNewlineAtEof: true });
	let added = 0;
	let removed = 0;

	for (const part of diffResult) {
		if (part.added) {
			added += part.count;
		} else if (part.removed) {
			removed += part.count;
		}
	}

	return { added, removed };
}
