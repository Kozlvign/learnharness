/** Where the Claude connection looks for the Claude Code CLI on Windows when
 * the app starts with a PATH that leaves out npm's global folder (parity with
 * upstream #854). Synthetic folders only; the real environment is never read. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { findClaudeExecutable } from "../src/agent/claude/executable.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-claude-exe-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function touch(file: string): string {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "");
	return file;
}

const pkg = (npm: string) => path.join(npm, "node_modules", "@anthropic-ai", "claude-code");

test("a global npm install under %APPDATA% is found with no PATH: claude.exe, then the package binary, then cli.js", () => {
	const home = fs.mkdtempSync(path.join(scratch, "home-"));
	const appData = fs.mkdtempSync(path.join(scratch, "appdata-"));
	const npm = path.join(appData, "npm");
	const env = { APPDATA: appData };

	const script = touch(path.join(pkg(npm), "cli.js"));
	assert.deepEqual(findClaudeExecutable(env, "win32", home), { path: script, script: true }, "cli.js runs through Node");

	const binary = touch(path.join(pkg(npm), "bin", "claude.exe"));
	assert.deepEqual(findClaudeExecutable(env, "win32", home), { path: binary, script: false }, "the package's native binary wins over cli.js");

	const direct = touch(path.join(npm, "claude.exe"));
	assert.equal(findClaudeExecutable(env, "win32", home)?.path, direct, "a claude.exe in the npm prefix comes first");

	const installer = touch(path.join(home, ".local", "bin", "claude.exe"));
	assert.equal(findClaudeExecutable(env, "win32", home)?.path, installer, "the native installer's location still comes before npm");
});

test("without APPDATA the npm prefix is the home folder's AppData\\Roaming\\npm", () => {
	const home = fs.mkdtempSync(path.join(scratch, "home-"));
	const binary = touch(path.join(pkg(path.join(home, "AppData", "Roaming", "npm")), "bin", "claude.exe"));
	assert.equal(findClaudeExecutable({}, "win32", home)?.path, binary);
	assert.equal(findClaudeExecutable({ APPDATA: "  " }, "win32", home)?.path, binary, "a blank APPDATA counts as missing");
});

test("an empty npm install, or one outside Windows, is not a match", () => {
	const home = fs.mkdtempSync(path.join(scratch, "home-"));
	const appData = fs.mkdtempSync(path.join(scratch, "appdata-"));
	fs.mkdirSync(path.join(pkg(path.join(appData, "npm")), "bin"), { recursive: true });
	assert.equal(findClaudeExecutable({ APPDATA: appData }, "win32", home), undefined, "folders without the binary are skipped");
	const binary = touch(path.join(pkg(path.join(appData, "npm")), "bin", "claude.exe"));
	assert.notEqual(findClaudeExecutable({ APPDATA: appData }, "linux", home)?.path, binary, "APPDATA is only searched on Windows");
});
