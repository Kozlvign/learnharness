/** Detects and suppresses Gemini/Antigravity raw text-leaked tool calls
 * (`call:default_api:mcp_lh_<tool>{...}` or `call:default_api:<tool>{...}`)
 * during streaming, before any internal arguments (like `correctAnswer` or
 * `hints`) can reach the learner or the transcript. */
import { TOOL_PREFIX } from "./session.ts";

const MARKERS = ["<|call|>call:default_api:", "<|call:default_api:", "call:default_api:"] as const;
const MAX_TOOL_NAME_LEN = 128;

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

/** Streaming filter for one agy prompt response. Holds back at most the tiny
 * suffix that could begin a leaked tool-call marker, so normal prose streams
 * with no delay and leaked arguments never flash on screen. */
export class LeakedToolCallFilter {
	private readonly enabled: boolean;
	private readonly declaredTools: ReadonlySet<string>;
	private state: "scanning" | "leaked" = "scanning";
	private buffer = "";
	private leakedName: string | undefined;

	constructor(toolNames: Iterable<string>) {
		this.declaredTools = new Set(toolNames);
		this.enabled = this.declaredTools.size > 0;
	}

	get leaked(): boolean { return this.state === "leaked"; }
	get toolName(): string | undefined { return this.leakedName; }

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

				for (const marker of MARKERS) {
					if (this.buffer.startsWith(marker, i)) {
						emitted += this.buffer.slice(0, i);
						const afterStart = i + marker.length;
						let j = afterStart;
						const limit = Math.min(this.buffer.length, afterStart + MAX_TOOL_NAME_LEN);
						while (j < limit && isToolNameChar(this.buffer.charCodeAt(j))) j++;

						if (j === this.buffer.length && j - afterStart < MAX_TOOL_NAME_LEN) {
							// Still reading the tool name across chunks; wait for `{` or a delimiter.
							this.buffer = this.buffer.slice(i);
							return emitted;
						}

						const rawName = this.buffer.slice(afterStart, j);
						if (rawName.length > 0 && j < this.buffer.length && this.buffer.charCodeAt(j) === 123 /* { */) {
							if (this.isRecognizedTool(rawName)) {
								this.leakedName = rawName.startsWith(TOOL_PREFIX) ? rawName.slice(TOOL_PREFIX.length) : rawName;
								this.state = "leaked";
								this.buffer = "";
								return emitted;
							}
							// Legitimate prose mentioning an unrelated `call:default_api:foo{`.
							emitted += this.buffer.slice(i, j + 1);
							this.buffer = this.buffer.slice(j + 1);
							continue outer;
						}

						// Not followed by `<name>{`; advance one char so overlapping markers still match.
						emitted += this.buffer.slice(i, i + 1);
						this.buffer = this.buffer.slice(i + 1);
						continue outer;
					}

					if (marker.startsWith(this.buffer.slice(i))) {
						emitted += this.buffer.slice(0, i);
						this.buffer = this.buffer.slice(i);
						return emitted;
					}
				}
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

	private isRecognizedTool(rawName: string): boolean {
		if (rawName.startsWith(TOOL_PREFIX) && rawName.length > TOOL_PREFIX.length) return true;
		return this.declaredTools.has(rawName);
	}
}

/** Internal recovery prompt sent once in the same live agy session when a tool
 * call leaked into plain text instead of invoking the MCP tool. */
export function leakedToolRetryPrompt(toolName: string | undefined, alreadyWroteProse: boolean): string {
	const call = toolName ? `\`${toolName}\`` : "your tool";
	const prose = alreadyWroteProse ? " Do not repeat the text you already wrote before the call." : "";
	return `[System note] Your previous call to ${call} was emitted as plain text (\`call:default_api:...\`) instead of a real tool call, so it was not executed and was hidden from the learner. Invoke ${call} now using a real tool call.${prose}`;
}
