/**
 * Shared helpers for the stores' read caches (docs/performance.md).
 *
 * A cached read is keyed by a file's signature: modification and change
 * times, size and inode. An atomic rename gives the file a new inode and a
 * write gives it a new mtime, so a write from any process is seen on the
 * next read. Callers still drop their entries on their own writes.
 */

import * as fs from "node:fs";

/** The file's signature, or null when it does not exist. */
export function fileSignature(file: string): string | null {
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
	} catch {
		return null;
	}
}

/**
 * Cached reads are shared by every caller, who must treat them as
 * read-only. Under tests they are frozen deeply, so a caller that changes
 * one in place fails loudly instead of corrupting the cache. In production
 * this returns the value untouched (freezing costs a full walk).
 */
export function freezeForTests<T>(value: T): T {
	if (process.env.NODE_ENV !== "test") return value;
	return deepFreeze(value);
}

function deepFreeze<T>(value: T): T {
	if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
	Object.freeze(value);
	for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key]);
	return value;
}
