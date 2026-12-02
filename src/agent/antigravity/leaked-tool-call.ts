/** Detects and suppresses Gemini/Antigravity raw text-leaked tool calls
 * (`call:default_api:mcp_lh_<tool>{...}`, `call:default_api:<tool>{...}`, or
 * XML `<tool_call ... name="mcp_lh_<tool>">{...}</tool_call>` /
 * `<tool_call>{"name":"mcp_lh_<tool>",...}</tool_call>`) during streaming,
 * before any internal arguments (like `correctAnswer` or `hints`) can reach
 * the learner or the transcript. */
import { TOOL_PREFIX } from "./session.ts";

export type LeakedToolCallFormat = "call" | "xml";

const CALL_MARKERS = ["<|call|>call:default_api:", "<|call:default_api:", "call:default_api:"] as const;
const XML_TAG = "<tool_call";
const MAX_TOOL_NAME_LEN = 128;
const MAX_XML_HEADER_LEN = 512;
const MAX_XML_BODY_PROBE_LEN = 1024;

function isToolNameChar(code: number): boolean {
	return (
		(code >= 48 && code <= 57) // 0-9
		|| (code >= 65 && code <= 90) // A-Z
		|| (code >= 97 && code <= 122) // a-z
		|| code === 95 // _
		|| code === 45 // -
		|| code === 46 // .
	);
}

function isValidToolName(name: string): boolean {
	if (!name || name.length > MAX_TOOL_NAME_LEN) return false;
	for (let i = 0; i < name.length; i++) {
		if (!isToolNameChar(name.charCodeAt(i))) return false;
	}
	return true;
}

function isWhitespace(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13;
}

function jsonObjectClosed(text: string): boolean {
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === 92 /* \ */) escaped = true;
			else if (ch === 34 /* " */) inString = false;
			continue;
		}
		if (ch === 34 /* " */) inString = true;
		else if (ch === 123 /* { */) depth++;
		else if (ch === 125 /* } */ && --depth === 0) return true;
	}
	return false;
}

type ProbeResult =
	| { kind: "none" }
	| { kind: "need-more" }
	| { kind: "leaked"; toolName: string; format: LeakedToolCallFormat }
	| { kind: "skip"; advance: number };

/** Streaming filter for one agy prompt response. Holds back at most the tiny
 * suffix that could begin a leaked tool-call marker, so normal prose streams
 * with no delay and leaked arguments never flash on screen. */
export class LeakedToolCallFilter {
	private readonly enabled: boolean;
	private readonly declaredTools: ReadonlySet<string>;
	private state: "scanning" | "leaked" = "scanning";
	private buffer = "";
	private leakedName: string | undefined;
	private leakedFormat: LeakedToolCallFormat | undefined;

	constructor(toolNames: Iterable<string>) {
		this.declaredTools = new Set(toolNames);
		this.enabled = this.declaredTools.size > 0;
	}

	get leaked(): boolean { return this.state === "leaked"; }
	get toolName(): string | undefined { return this.leakedName; }
	get format(): LeakedToolCallFormat | undefined { return this.leakedFormat; }

	push(chunk: string): string {
		if (!chunk) return "";
		if (!this.enabled) return chunk;
		if (this.state === "leaked") return "";

		this.buffer += chunk;
		let emitted = "";

		outer: while (this.buffer.length > 0) {
			for (let i = 0; i < this.buffer.length; i++) {
				const ch = this.buffer.charCodeAt(i);
				if (ch !== 60 /* < */ && ch !== 99 /* c */) continue;

				const result = this.probeAt(i);
				if (result.kind === "none") continue;
				if (result.kind === "leaked") {
					emitted += this.buffer.slice(0, i);
					this.leakedName = result.toolName;
					this.leakedFormat = result.format;
					this.state = "leaked";
					this.buffer = "";
					return emitted;
				}
				if (result.kind === "need-more") {
					emitted += this.buffer.slice(0, i);
					this.buffer = this.buffer.slice(i);
					return emitted;
				}
				emitted += this.buffer.slice(0, i + result.advance);
				this.buffer = this.buffer.slice(i + result.advance);
				continue outer;
			}

			emitted += this.buffer;
			this.buffer = "";
		}

		return emitted;
	}

	/** Releases any non-leaked trailing text held at the end of a prompt or before a tool call. */
	flush(): string {
		if (this.state === "leaked") {
			this.buffer = "";
			return "";
		}
		const rest = this.buffer;
		this.buffer = "";
		return rest;
	}

	private probeAt(i: number): ProbeResult {
		const tail = this.buffer.slice(i);
		for (const marker of CALL_MARKERS) {
			if (this.buffer.startsWith(marker, i)) {
				const afterStart = i + marker.length;
				let j = afterStart;
				const limit = Math.min(this.buffer.length, afterStart + MAX_TOOL_NAME_LEN);
				while (j < limit && isToolNameChar(this.buffer.charCodeAt(j))) j++;

				if (j === this.buffer.length && j - afterStart < MAX_TOOL_NAME_LEN) {
					// Still reading the tool name across chunks; wait for `{` or a delimiter.
					return { kind: "need-more" };
				}

				const rawName = this.buffer.slice(afterStart, j);
				if (rawName.length > 0 && j < this.buffer.length && this.buffer.charCodeAt(j) === 123 /* { */) {
					if (this.isRecognizedTool(rawName)) {
						return { kind: "leaked", toolName: this.normalizeToolName(rawName), format: "call" };
					}
					// Legitimate prose mentioning an unrelated `call:default_api:foo{`.
					return { kind: "skip", advance: j + 1 - i };
				}

				// Not followed by `<name>{`; advance one char so overlapping markers still match.
				return { kind: "skip", advance: 1 };
			}

			if (marker.startsWith(tail)) return { kind: "need-more" };
		}

		if (this.buffer.charCodeAt(i) === 60 /* < */) {
			return this.probeXmlToolCall(i, tail);
		}
		return { kind: "none" };
	}

	private probeXmlToolCall(i: number, tail: string): ProbeResult {
		if (this.buffer.startsWith(XML_TAG, i)) {
			const afterTag = i + XML_TAG.length;
			if (afterTag === this.buffer.length) return { kind: "need-more" };

			const nextCode = this.buffer.charCodeAt(afterTag);
			if (!isWhitespace(nextCode) && nextCode !== 62 /* > */) return { kind: "none" };

			const gt = this.buffer.indexOf(">", afterTag);
			if (gt === -1) {
				return this.buffer.length - i < MAX_XML_HEADER_LEN ? { kind: "need-more" } : { kind: "skip", advance: 1 };
			}

			const attrs = this.buffer.slice(afterTag, gt);
			const nameMatch = /(?:^|\s)name\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(attrs);
			if (nameMatch) {
				const rawName = (nameMatch[1] ?? nameMatch[2] ?? "").trim();
				if (this.isRecognizedTool(rawName)) {
					return { kind: "leaked", toolName: this.normalizeToolName(rawName), format: "xml" };
				}
				return { kind: "skip", advance: 1 };
			}

			// Fallback for body-JSON form: `<tool_call>{"name": "mcp_lh_<tool>", ...}</tool_call>`.
			let k = gt + 1;
			while (k < this.buffer.length && isWhitespace(this.buffer.charCodeAt(k))) k++;
			if (k === this.buffer.length) {
				return k - i < MAX_XML_HEADER_LEN ? { kind: "need-more" } : { kind: "skip", advance: 1 };
			}
			if (this.buffer.charCodeAt(k) !== 123 /* { */) return { kind: "skip", advance: 1 };

			const body = this.buffer.slice(k, Math.min(this.buffer.length, k + MAX_XML_BODY_PROBE_LEN));
			for (const jsonName of body.matchAll(/"name"\s*:\s*"([^"]+)"/g)) {
				const rawName = jsonName[1]!.trim();
				if (this.isRecognizedTool(rawName)) {
					return { kind: "leaked", toolName: this.normalizeToolName(rawName), format: "xml" };
				}
			}

			if (body.includes("</tool_call>") || jsonObjectClosed(body) || this.buffer.length - k >= MAX_XML_BODY_PROBE_LEN) {
				return { kind: "skip", advance: 1 };
			}
			return { kind: "need-more" };
		}

		if (XML_TAG.startsWith(tail)) return { kind: "need-more" };
		return { kind: "none" };
	}

	private isRecognizedTool(rawName: string): boolean {
		if (!isValidToolName(rawName)) return false;
		if (rawName.startsWith(TOOL_PREFIX) && rawName.length > TOOL_PREFIX.length) return true;
		return this.declaredTools.has(rawName);
	}

	private normalizeToolName(rawName: string): string {
		return rawName.startsWith(TOOL_PREFIX) ? rawName.slice(TOOL_PREFIX.length) : rawName;
	}
}

/** Internal recovery prompt sent once in the same live agy session when a tool
 * call leaked into plain text instead of invoking the MCP tool. */
export function leakedToolRetryPrompt(
	toolName: string | undefined,
	alreadyWroteProse: boolean,
	format: LeakedToolCallFormat = "call",
): string {
	const call = toolName ? `\`${toolName}\`` : "your tool";
	const syntax = format === "xml" ? "`<tool_call ...>`" : "`call:default_api:...`";
	const prose = alreadyWroteProse ? " Do not repeat the text you already wrote before the call." : "";
	return `[System note] Your previous call to ${call} was emitted as plain text (${syntax}) instead of a real tool call, so it was not executed and was hidden from the learner. Invoke ${call} now using a real tool call.${prose}`;
}
