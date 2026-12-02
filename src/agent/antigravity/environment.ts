/** Where Antigravity's files live and what its processes see.
 *
 * agy runs with a profile only LearnHarness uses (`GEMINI_HOME` and
 * `--gemini-dir`), so its sign-in, settings, MCP servers and conversations never
 * touch the user's own `~/.gemini`. Shared state (sign-in, logs, conversations)
 * lives in `<profile>/antigravity-acp`, while each `agy` process gets its own
 * `--gemini-dir` containing LearnHarness's agent definition (no built-in tools),
 * its own `config/mcp_config.json`, and a link to the shared `antigravity-acp`.
 * That way agy's live reload of `mcp_config.json` in one process never affects
 * any other running session. */
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { AUTH_PROVIDER_ENV_VARS } from "../../core/auth-keys.ts";

export const AGENT_NAME = "learnharness";
/** The server name agy gives LearnHarness's tools: they appear as `mcp_lh_<tool>`. */
export const TOOL_SERVER = "lh";

export function antigravityDir(): string { return path.join(PATHS.data, "antigravity"); }
export function profileDir(): string { return path.join(antigravityDir(), "profile"); }
export function workspaceDir(): string { return path.join(antigravityDir(), "workspace"); }
export function runtimeDir(): string { return path.join(antigravityDir(), "runtime"); }
function tempRoot(): string { return path.join(antigravityDir(), "tmp"); }
/** agy keeps its sign-in, logs and conversations here, beneath the profile. */
export const APP_DATA_DIR = "antigravity-acp";
export function appDataDir(): string { return path.join(profileDir(), APP_DATA_DIR); }

/** Removed so agy uses its own Google sign-in, never a key or project
 * LearnHarness or the shell put into its environment. */
const REMOVED = new Set([
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_APPLICATION_CREDENTIALS",
	"GOOGLE_CLOUD_PROJECT",
	"GOOGLE_CLOUD_LOCATION",
	"GOOGLE_CLOUD_QUOTA_PROJECT",
	"GOOGLE_GENAI_USE_VERTEXAI",
	"GCLOUD_PROJECT",
	"CLOUDSDK_CORE_PROJECT",
	"GEMINI_HOME",
	"BROWSER",
	"PYTHONUNBUFFERED",
	"ELECTRON_RUN_AS_NODE",
	"NODE_OPTIONS",
	// An inherited pipe whose owner exited makes child processes print Crashpad errors.
	"CHROME_CRASHPAD_PIPE_NAME",
]);
const PROVIDER_KEYS = new Set([...AUTH_PROVIDER_ENV_VARS].map((name) => name.toUpperCase()));

/** The environment of one agy process. `temp` is that process's own temporary
 * folder; `geminiHome` is that process's own `--gemini-dir`. */
export function antigravityEnv(
	temp: string,
	source: Record<string, string | undefined> = process.env,
	platform: NodeJS.Platform = process.platform,
	geminiHome: string = profileDir(),
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(source)) {
		if (value === undefined) continue;
		const upper = name.toUpperCase();
		// LH_* includes the desktop API secret; provider keys are LearnHarness's.
		if (upper.startsWith("LH_") || upper.startsWith("AGY_") || REMOVED.has(upper) || PROVIDER_KEYS.has(upper)) continue;
		env[name] = value;
	}
	env.GEMINI_HOME = geminiHome;
	env.AGY_ACP_FORCE_FILE_STORAGE = "1";
	// LearnHarness installs updates itself; agy's troubleshooting docs specify "true".
	env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
	// agy 1.5 keeps Google sign-ins in one OS keyring entry shared by every
	// profile unless it believes it runs over SSH. Then it stores this profile's
	// sign-in in the profile and signs in with `--login` (a pasted code).
	env.SSH_CONNECTION = source.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0";
	if (platform === "win32") { env.TEMP = temp; env.TMP = temp; }
	else env.TMPDIR = temp;
	return env;
}

/** Removes a per-process run folder, unlinking the shared `antigravity-acp`
 * link first so cleanup can never touch the shared profile data. */
function safeRemoveRunDir(runDir: string): void {
	const link = path.join(runDir, "gemini", APP_DATA_DIR);
	try {
		if (!lstatSync(link).isSymbolicLink()) return;
		unlinkSync(link);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") return;
	}
	try { rmSync(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
	catch { /* swept next time */ }
}

interface RunDirState {
	sweptRoots: Set<string>;
	active: Set<string>;
}
const RUN_DIRS_KEY = Symbol.for("lh.antigravity.runDirs");
function runDirState(): RunDirState {
	const global = globalThis as typeof globalThis & { [RUN_DIRS_KEY]?: RunDirState };
	return global[RUN_DIRS_KEY] ??= { sweptRoots: new Set(), active: new Set() };
}

function owningPid(name: string): number | undefined {
	const match = /^run-(\d+)-/.exec(name);
	return match ? Number(match[1]) : undefined;
}

function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

/** Removes stale `run-*` directories left by dead processes, skipping any active
 * run directory of this process or another still-running process. */
export function sweepStaleRunDirs(root: string = tempRoot()): void {
	const state = runDirState();
	for (const name of safeList(root)) {
		if (!name.startsWith("run-")) continue;
		const full = path.join(root, name);
		if (state.active.has(full)) continue;
		const pid = owningPid(name);
		if (pid !== undefined && isPidAlive(pid)) continue;
		safeRemoveRunDir(full);
	}
}

export interface ProcessRunDir {
	/** Process-private temporary folder (`TEMP`/`TMP`/`TMPDIR`). */
	dir: string;
	/** Process-private `--gemini-dir` / `GEMINI_HOME` with its own MCP config. */
	geminiDir: string;
	remove: () => void;
}

/** A per-process runtime directory for one agy process, removed when it exits:
 * - `tmp/`: process-private `TEMP`/`TMP`/`TMPDIR`;
 * - `gemini/`: process-private `--gemini-dir` containing `config/mcp_config.json`,
 *   LearnHarness's agent definition, and a link to the shared `antigravity-acp`
 *   folder (sign-in and saved conversations).
 * Leftovers from processes that were killed are swept once per server process
 * (tracked on `globalThis`, so duplicated server chunks never sweep active dirs). */
export function processRunDir(mcp: McpEntry | null): ProcessRunDir {
	prepareProfile();
	const root = tempRoot();
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const state = runDirState();
	if (!state.sweptRoots.has(root)) {
		state.sweptRoots.add(root);
		sweepStaleRunDirs(root);
	}
	const runDir = mkdtempSync(path.join(root, `run-${process.pid}-`));
	state.active.add(runDir);
	const dir = path.join(runDir, "tmp");
	const geminiDir = path.join(runDir, "gemini");
	const configDir = path.join(geminiDir, "config");
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		mkdirSync(path.join(configDir, "agents", AGENT_NAME), { recursive: true, mode: 0o700 });
		// Windows junctions require no elevated privileges and behave like dir symlinks.
		symlinkSync(appDataDir(), path.join(geminiDir, APP_DATA_DIR), process.platform === "win32" ? "junction" : "dir");
		// Mark config as already migrated so agy uses this process's mcp_config.json as-is.
		writeFileSync(path.join(configDir, ".migrated"), "", { mode: 0o600 });
		writeFileSync(path.join(configDir, "agents", AGENT_NAME, "agent.md"), AGENT_FILE, { mode: 0o600 });
		writeMcpConfig(mcp, geminiDir);
	} catch (error) {
		state.active.delete(runDir);
		safeRemoveRunDir(runDir);
		throw error;
	}
	return {
		dir,
		geminiDir,
		remove: () => {
			state.active.delete(runDir);
			safeRemoveRunDir(runDir);
		},
	};
}

function safeList(dir: string): string[] { try { return readdirSync(dir); } catch { return []; } }

function writeIfChanged(file: string, content: string): void {
	try { if (readFileSync(file, "utf8") === content) return; } catch { /* absent */ }
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, content, { mode: 0o600 });
	renameSync(temp, file);
}

/** The one agent LearnHarness runs: no built-in tools (`tools: []`). Each
 * session appends LearnHarness's own system prompt to it. */
const AGENT_FILE = `---
name: ${AGENT_NAME}
description: LearnHarness's agent. Its instructions and tools come from LearnHarness.
mainAgent: true
subagent: false
tools: []
---
You are running inside LearnHarness, a learning app. The instructions that follow are your system prompt for this conversation: follow them exactly, and use only the tools they give you.
`;

/** Creates the shared profile, app-data folder and workspace. Idempotent. */
export function prepareProfile(): void {
	for (const dir of [profileDir(), appDataDir(), workspaceDir()]) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export interface McpEntry { url: string; token: string; tools: string[] }

/** Writes the MCP server config for one agy process into `targetProfile/config/mcp_config.json`.
 * agy honors `timeoutSeconds` only in its config files (servers passed over ACP
 * are cut off after 3 minutes, while a question can wait longer for the learner).
 * Because agy watches `mcp_config.json` and hot-reloads MCP servers live, each
 * process gets its own isolated profile config dir. `null` writes no server
 * (tool-less helpers, probes and sign-in). */
export function writeMcpConfig(entry: McpEntry | null, targetProfile: string = profileDir()): void {
	const servers = entry ? {
		[TOOL_SERVER]: {
			serverUrl: entry.url,
			headers: { Authorization: `Bearer ${entry.token}` },
			timeoutSeconds: -1,
			// Eager tools are declared to the model directly. Lazy ones would need
			// built-in file tools this agent does not have.
			tools: Object.fromEntries(entry.tools.map((name) => [name, { eager: true }])),
		},
	} : {};
	writeIfChanged(path.join(targetProfile, "config", "mcp_config.json"), `${JSON.stringify({ mcpServers: servers }, null, "\t")}\n`);
}

/** Removes the files agy keeps for a conversation (probe sessions). */
export function removeConversationFiles(sessionId: string): void {
	if (!/^[\w-]{8,80}$/.test(sessionId)) return;
	const base = appDataDir();
	for (const target of [path.join(base, "conversations", `${sessionId}.db`), path.join(base, "brain", sessionId), path.join(base, "annotations", `${sessionId}.pbtxt`)]) {
		try { rmSync(target, { recursive: true, force: true }); } catch { /* best effort */ }
	}
}
