/**
 * An append-only JSONL record store for Wave 3's modules (fork,
 * docs/wave3-synthesis-and-transfer.md): each write appends the whole
 * record; a read folds the lines by id (the last line wins). The fold is
 * cached by the file's signature (size and modification time), so a read
 * without a change costs one `stat` (docs/performance.md).
 */
import fs from "node:fs";
import path from "node:path";

export interface JsonlRecordStore<T extends { id: string }> {
	/** Every record, the most recently written last. */
	read(dataDir?: string): T[];
	get(id: string, dataDir?: string): T | null;
	put(record: T, dataDir?: string): T;
	/** Drop the cache (tests). */
	clearCache(): void;
}

export function createJsonlRecordStore<T extends { id: string }>(options: {
	file: (dataDir: string) => string;
	parse: (raw: unknown) => T | null;
	defaultDataDir: () => string;
}): JsonlRecordStore<T> {
	const caches = new Map<string, { signature: string; records: Map<string, T> }>();
	const signatureOf = (file: string): string => {
		try {
			const stat = fs.statSync(file);
			return `${stat.size}:${stat.mtimeMs}`;
		} catch {
			return "absent";
		}
	};
	const load = (dataDir: string): Map<string, T> => {
		const file = options.file(dataDir);
		const signature = signatureOf(file);
		const cached = caches.get(file);
		if (cached && cached.signature === signature) return cached.records;
		const records = new Map<string, T>();
		if (signature !== "absent") {
			const text = fs.readFileSync(file, "utf-8");
			for (const line of text.split("\n")) {
				if (!line.trim()) continue;
				try {
					const record = options.parse(JSON.parse(line));
					if (!record) continue;
					records.delete(record.id);
					records.set(record.id, record);
				} catch {
					/* a torn line is skipped */
				}
			}
		}
		caches.set(file, { signature, records });
		return records;
	};
	return {
		read(dataDir = options.defaultDataDir()) {
			return [...load(dataDir).values()];
		},
		get(id, dataDir = options.defaultDataDir()) {
			return load(dataDir).get(id) ?? null;
		},
		put(record, dataDir = options.defaultDataDir()) {
			const file = options.file(dataDir);
			const records = load(dataDir);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
			records.delete(record.id);
			records.set(record.id, record);
			caches.set(file, { signature: signatureOf(file), records });
			return record;
		},
		clearCache() {
			caches.clear();
		},
	};
}
