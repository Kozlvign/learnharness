/**
 * The bank's topic tree, flattened for lists and pickers (fork feature,
 * docs/questions-and-mastery.md).
 */
import type { QuestionTopic } from "@/src/core";

export interface TopicRow<T extends QuestionTopic = QuestionTopic> {
	topic: T;
	depth: number;
	path: string[];
}

/** Depth-first, siblings by name. A topic whose parent is missing is a root. */
export function flattenTopics<T extends QuestionTopic>(topics: readonly T[]): TopicRow<T>[] {
	const ids = new Set(topics.map((topic) => topic.id));
	const children = new Map<string | null, T[]>();
	for (const topic of topics) {
		const parent = topic.parentId && ids.has(topic.parentId) ? topic.parentId : null;
		const list = children.get(parent) ?? [];
		list.push(topic);
		children.set(parent, list);
	}
	for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name));
	const out: TopicRow<T>[] = [];
	const seen = new Set<string>();
	const walk = (parent: string | null, depth: number, path: string[]) => {
		for (const topic of children.get(parent) ?? []) {
			if (seen.has(topic.id)) continue;
			seen.add(topic.id);
			const own = [...path, topic.name];
			out.push({ topic, depth, path: own });
			walk(topic.id, depth + 1, own);
		}
	};
	walk(null, 0, []);
	return out;
}
