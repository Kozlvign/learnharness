// Fork: study time (docs/study-time.md). Server store state machine,
// focus-guard away reconciliation, stale recovery, clean shutdown, CRUD,
// and HTTP route security & payload contracts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-time-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { STUDY_TIME_HEADER } = await import("../src/core/study-time/contract.ts");
const store = await import("../src/server/study-time/store.ts");
const http = await import("../src/server/study-time/http.ts");

function resetDataDir() {
	const dir = store.studyTimeDir();
	fs.rmSync(dir, { recursive: true, force: true });
}

function req(urlPath: string, opts: { method?: string; body?: unknown; header?: boolean; origin?: string | null } = {}): Request {
	const method = opts.method ?? "GET";
	const headers = new Headers();
	if (opts.origin !== null) headers.set("origin", opts.origin ?? "http://localhost:3000");
	if (opts.header !== false && method !== "GET") headers.set(STUDY_TIME_HEADER, "1");
	if (opts.body !== undefined) headers.set("content-type", "application/json");
	return new Request(`http://localhost:3000${urlPath}`, {
		method,
		headers,
		body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
	});
}

describe("study-time server store state machine", () => {
	beforeEach(resetDataDir);

	it("starts, switches contexts, filters sub-minute segments, and stops cleanly", async () => {
		const t0 = Date.UTC(2026, 10, 28, 12, 0, 0);
		await store.applyStudyTimeAction(
			{ action: "start", context: { kind: "teach", chatId: "c1", chatTitle: "Calculus", folderId: "f1", folderName: "Math" } },
			{ nowMs: t0 },
		);

		// 30s later: switch to c2 (below 60s minBlockSeconds → c1 segment discarded, c2 starts)
		await store.applyStudyTimeAction(
			{ action: "switch-context", context: { kind: "practice", chatId: "c2", chatTitle: "Limits Practice", folderId: "f1", folderName: "Math" } },
			{ nowMs: t0 + 30_000 },
		);
		assert.equal(store.readStudyBlocks().length, 0);

		// 20 minutes later: stop → saves c2 block (20m) and returns timer to idle
		const stopped = await store.applyStudyTimeAction({ action: "stop" }, { nowMs: t0 + 30_000 + 20 * 60_000 });
		assert.equal(stopped.status, "idle");
		const blocks = store.readStudyBlocks();
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]!.chatId, "c2");
		assert.equal(blocks[0]!.kind, "practice");
		assert.equal(blocks[0]!.durationMs, 20 * 60_000);
	});

	it("never lets auto-start override an explicit manual pause", async () => {
		const t0 = Date.UTC(2026, 10, 28, 12, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		await store.applyStudyTimeAction({ action: "pause", reason: "manual" }, { nowMs: t0 + 2 * 60_000 });
		const afterAuto = await store.applyStudyTimeAction(
			{ action: "start", source: "auto", context: { kind: "teach", chatId: "c1" } },
			{ nowMs: t0 + 3 * 60_000 },
		);
		assert.equal(afterAuto.status, "paused");
		assert.equal(afterAuto.pauseReason, "manual");
	});

	it("handles away pause and calm reconciliation (discard, keep, adjust)", async () => {
		const t0 = Date.UTC(2026, 10, 28, 14, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1", chatTitle: "Algebra" } }, { nowMs: t0 });

		// User blurred at t0+10m; guard pauses at t0+13m cutting active segment back to t0+10m
		const paused = await store.applyStudyTimeAction(
			{ action: "pause", reason: "away", awayStartedAt: new Date(t0 + 10 * 60_000).toISOString() },
			{ nowMs: t0 + 13 * 60_000 },
		);
		assert.equal(paused.status, "paused");
		assert.ok(paused.pendingAway);
		assert.equal(store.readStudyBlocks().length, 1);
		assert.equal(store.readStudyBlocks()[0]!.durationMs, 10 * 60_000);

		// At t0+30m user returns and chooses "adjust" for 8 minutes → adds an 8m block and resumes
		const adjusted = await store.applyStudyTimeAction(
			{ action: "reconcile-away", resolution: "adjust", minutes: 8, resume: true },
			{ nowMs: t0 + 30 * 60_000 },
		);
		assert.equal(adjusted.status, "running");
		assert.equal(adjusted.pendingAway, null);
		const blocks = store.readStudyBlocks();
		assert.equal(blocks.length, 2);
		assert.equal(blocks[1]!.durationMs, 8 * 60_000);

		// Pause again and test "discard"
		await store.applyStudyTimeAction(
			{ action: "pause", reason: "idle", awayStartedAt: new Date(t0 + 35 * 60_000).toISOString() },
			{ nowMs: t0 + 40 * 60_000 },
		);
		const discarded = await store.applyStudyTimeAction(
			{ action: "reconcile-away", resolution: "discard", resume: false },
			{ nowMs: t0 + 50 * 60_000 },
		);
		assert.equal(discarded.pendingAway, null);
		assert.equal(discarded.status, "paused");
		assert.equal(store.readStudyBlocks().length, 3); // the 5m active block only, gap discarded
	});

	it("recovers stale running timers up to lastHeartbeatAt and finalizes cleanly on shutdown", async () => {
		const t0 = Date.UTC(2026, 10, 28, 10, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		await store.applyStudyTimeAction({ action: "heartbeat" }, { nowMs: t0 + 15 * 60_000 });

		// 3 hours later without heartbeat (crash/sleep) → recovers 15m confirmed + exposes recovery gap
		const recovered = await store.readActiveStudyTimer(t0 + 195 * 60_000);
		assert.equal(recovered.status, "paused");
		assert.equal(recovered.pauseReason, "recovery");
		assert.equal(recovered.pendingAway?.reason, "recovery");
		assert.equal(store.readStudyBlocks().length, 1);
		assert.equal(store.readStudyBlocks()[0]!.durationMs, 15 * 60_000);

		// Start again and test clean shutdown flush
		await store.applyStudyTimeAction({ action: "resume" }, { nowMs: t0 + 200 * 60_000 });
		await store.finalizeStudyTimeOnShutdown(t0 + 210 * 60_000);
		const afterBoot = await store.readActiveStudyTimer(t0 + 600 * 60_000);
		assert.equal(afterBoot.status, "idle");
		assert.equal(store.readStudyBlocks().length, 2);
		assert.equal(store.readStudyBlocks()[1]!.durationMs, 10 * 60_000);
	});

	it("supports soft goals via heartbeat and timed breaks without counting break time", async () => {
		const t0 = Date.UTC(2026, 10, 28, 9, 0, 0);
		await store.applyStudyTimeAction({ action: "start", softGoalMinutes: 20, context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		const reached = await store.applyStudyTimeAction({ action: "heartbeat" }, { nowMs: t0 + 21 * 60_000 });
		assert.equal(reached.status, "running"); // never stops on soft goal
		assert.ok(reached.softGoalReachedAt);

		const onBreak = await store.applyStudyTimeAction({ action: "start-break", minutes: 5 }, { nowMs: t0 + 25 * 60_000 });
		assert.equal(onBreak.status, "break");
		assert.equal(store.readStudyBlocks().length, 1);
		assert.equal(store.readStudyBlocks()[0]!.durationMs, 25 * 60_000);

		const endedBreak = await store.applyStudyTimeAction({ action: "end-break", resume: false }, { nowMs: t0 + 30 * 60_000 });
		assert.equal(endedBreak.status, "paused");
		assert.equal(store.readStudyBlocks().length, 1); // 5m break NOT recorded as study
	});
});

describe("study-time offline time never counts", () => {
	beforeEach(resetDataDir);

	const min = 60_000;

	/** The server's pulses from `fromMs` to `toMs`, as the running app sends them. */
	async function pulse(fromMs: number, toMs: number) {
		for (let at = fromMs; at <= toMs; at += store.STUDY_TIME_ALIVE_TICK_MS) await store.tickStudyTimeLiveness(at);
	}

	it("ends a paused sitting the computer was shut down from, without offering the night", async () => {
		// 20:10 start; 20:23 last activity; 20:28 idle pause; 20:30 Windows shuts
		// the app down without a graceful flush; 07:13 the app opens again.
		const t0 = Date.UTC(2026, 10, 29, 23, 10, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		await pulse(t0 + 30_000, t0 + 17.5 * min);
		const paused = await store.applyStudyTimeAction(
			{ action: "pause", reason: "idle", awayStartedAt: new Date(t0 + 13 * min).toISOString() },
			{ nowMs: t0 + 18 * min },
		);
		assert.equal(paused.pendingAway?.reason, "idle");
		await pulse(t0 + 18.5 * min, t0 + 20 * min);

		const morning = await store.readActiveStudyTimer(t0 + 10 * 60 * min);
		assert.equal(morning.status, "idle");
		assert.equal(morning.pendingAway, null);
		assert.equal(morning.lastAliveAt, null);
		const blocks = store.readStudyBlocks();
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]!.durationMs, 13 * min);
	});

	it("saves a running segment up to the last pulse before the silence", async () => {
		const t0 = Date.UTC(2026, 10, 29, 23, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		await pulse(t0 + 30_000, t0 + 20 * min);

		// The first renderer heartbeat after waking up finds the silence.
		const woke = await store.applyStudyTimeAction({ action: "heartbeat" }, { nowMs: t0 + 9 * 60 * min });
		assert.equal(woke.status, "idle");
		assert.equal(woke.pendingAway, null);
		const blocks = store.readStudyBlocks();
		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]!.durationMs, 20 * min);
	});

	it("keeps a sitting whose pulses arrive within the slack", async () => {
		const t0 = Date.UTC(2026, 10, 29, 9, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		await store.tickStudyTimeLiveness(t0 + min);
		const live = await store.readActiveStudyTimer(t0 + min + store.STUDY_TIME_OFFLINE_GAP_MS);
		assert.equal(live.status, "running");
		assert.equal(store.readStudyBlocks().length, 0);
	});

	it("never lets a new sitting inherit an earlier sitting's pulse", async () => {
		const t0 = Date.UTC(2026, 10, 29, 9, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		await store.tickStudyTimeLiveness(t0 + min);
		await store.applyStudyTimeAction({ action: "stop" }, { nowMs: t0 + 5 * min });
		await store.tickStudyTimeLiveness(t0 + 6 * min);

		const later = t0 + 10 * 60 * min;
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: later });
		const running = await store.readActiveStudyTimer(later + min);
		assert.equal(running.status, "running");
	});

	it("ends the sitting at the suspend moment, running or paused with away time", async () => {
		const t0 = Date.UTC(2026, 10, 29, 14, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		// The suspend signal is handled only after the computer wakes up.
		const asleep = await store.applyStudyTimeAction(
			{ action: "offline", at: new Date(t0 + 20 * min).toISOString() },
			{ nowMs: t0 + 2 * 60 * min },
		);
		assert.equal(asleep.status, "idle");
		assert.equal(store.readStudyBlocks().length, 1);
		assert.equal(store.readStudyBlocks()[0]!.durationMs, 20 * min);

		const t1 = t0 + 3 * 60 * min;
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t1 });
		await store.applyStudyTimeAction(
			{ action: "pause", reason: "away", awayStartedAt: new Date(t1 + 10 * min).toISOString() },
			{ nowMs: t1 + 13 * min },
		);
		const pausedAsleep = await store.applyStudyTimeAction(
			{ action: "offline", at: new Date(t1 + 15 * min).toISOString() },
			{ nowMs: t1 + 15 * min },
		);
		assert.equal(pausedAsleep.status, "idle");
		assert.equal(pausedAsleep.pendingAway, null);
		assert.equal(store.readStudyBlocks().length, 2);
		assert.equal(store.readStudyBlocks()[1]!.durationMs, 10 * min);
	});

	it("keeps the away card for a locked screen while the computer stays on", async () => {
		const t0 = Date.UTC(2026, 10, 29, 15, 0, 0);
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } }, { nowMs: t0 });
		await pulse(t0 + 30_000, t0 + 9.5 * min);
		await store.applyStudyTimeAction(
			{ action: "pause", reason: "sleep", awayStartedAt: new Date(t0 + 10 * min).toISOString() },
			{ nowMs: t0 + 10 * min },
		);
		await pulse(t0 + 10.5 * min, t0 + 40 * min);

		const unlocked = await store.readActiveStudyTimer(t0 + 40 * min + 10_000);
		assert.equal(unlocked.status, "paused");
		assert.equal(unlocked.pendingAway?.reason, "sleep");
		assert.equal(unlocked.pendingAway?.endedAt, new Date(t0 + 40 * min + 10_000).toISOString());
	});
});

describe("study-time HTTP endpoints & manual CRUD", () => {
	beforeEach(resetDataDir);

	it("accepts the offline action only with the custom header", async () => {
		await store.applyStudyTimeAction({ action: "start", context: { kind: "teach", chatId: "c1" } });
		const refused = await http.studyTimeActionResponse(req("/api/study-time/action", { method: "POST", body: { action: "offline" }, header: false }));
		assert.equal(refused.status, 403);
		const res = await http.studyTimeActionResponse(
			req("/api/study-time/action", { method: "POST", body: { action: "offline", at: new Date().toISOString() } }),
		);
		assert.equal(res.status, 200);
		const body = (await res.json()) as { timer: { status: string } };
		assert.equal(body.timer.status, "idle");
	});

	it("enforces same-origin + custom header on writes and supports CRUD + CSV/JSON export", async () => {
		const refused = await http.studyTimeSettingsResponse(req("/api/study-time/settings", { method: "PUT", body: { soundEnabled: true }, header: false }));
		assert.equal(refused.status, 403);

		const putRes = await http.studyTimeSettingsResponse(req("/api/study-time/settings", { method: "PUT", body: { displayMode: "seconds", dayStartHour: 3 } }));
		assert.equal(putRes.status, 200);
		const putBody = (await putRes.json()) as { settings: { displayMode: string; dayStartHour: number } };
		assert.equal(putBody.settings.displayMode, "seconds");
		assert.equal(putBody.settings.dayStartHour, 3);

		// Manual create
		const startIso = new Date(2026, 10, 28, 10, 0, 0).toISOString();
		const endIso = new Date(2026, 10, 28, 10, 45, 0).toISOString();
		const createRes = await http.studyTimeBlocksResponse(
			req("/api/study-time/blocks", { method: "POST", body: { startedAt: startIso, endedAt: endIso, kind: "general", note: "Stewart 2.2" } }),
		);
		assert.equal(createRes.status, 201);
		const { block } = (await createRes.json()) as { block: { id: string; durationMs: number; note?: string } };
		assert.equal(block.durationMs, 45 * 60_000);
		assert.equal(block.note, "Stewart 2.2");

		// Update block
		const newEndIso = new Date(2026, 10, 28, 11, 0, 0).toISOString();
		const updateRes = await http.studyTimeBlockByIdResponse(
			req(`/api/study-time/blocks/${block.id}`, { method: "PUT", body: { endedAt: newEndIso, kind: "practice" } }),
			block.id,
		);
		assert.equal(updateRes.status, 200);
		const updated = (await updateRes.json()) as { block: { durationMs: number; kind: string } };
		assert.equal(updated.block.durationMs, 60 * 60_000);
		assert.equal(updated.block.kind, "practice");

		// Stats endpoint
		const statsRes = await http.studyTimeStatsResponse(req("/api/study-time/stats?granularity=day&anchor=2026-11-28"));
		assert.equal(statsRes.status, 200);
		const stats = (await statsRes.json()) as { summary: { totalMs: number }; byKind: { practice: number } };
		assert.equal(stats.summary.totalMs, 60 * 60_000);
		assert.equal(stats.byKind.practice, 60 * 60_000);

		// Export CSV & JSON
		const csvRes = await http.studyTimeExportResponse(req("/api/study-time/export?format=csv"));
		assert.equal(csvRes.status, 200);
		assert.match(csvRes.headers.get("content-disposition") ?? "", /\.csv"/);
		assert.match(await csvRes.text(), /Stewart 2\.2/);

		const jsonRes = await http.studyTimeExportResponse(req("/api/study-time/export?format=json"));
		assert.equal(jsonRes.status, 200);
		assert.match(jsonRes.headers.get("content-disposition") ?? "", /\.json"/);

		// Delete block
		const delRes = await http.studyTimeBlockByIdResponse(
			req(`/api/study-time/blocks/${block.id}`, { method: "DELETE" }),
			block.id,
		);
		assert.equal(delRes.status, 200);
		assert.equal(store.readStudyBlocks().length, 0);
	});
});

describe("electron/study-guard.cjs", () => {
	it("enforces trusted sender, forwards focus/power events, and always sends silent notifications", async () => {
		const { createRequire } = await import("node:module");
		const reqCjs = createRequire(import.meta.url);
		const { createStudyGuard } = reqCjs("../electron/study-guard.cjs") as {
			createStudyGuard: (deps: Record<string, unknown>) => { attachWindow: (w: unknown) => void; dispose: () => void };
		};
		const { EventEmitter } = await import("node:events");

		const handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();
		const sent: Array<{ channel: string; payload: unknown }> = [];
		const shownNotifications: Array<{ title: string; body: string; silent: boolean }> = [];
		let focusedCount = 0;

		const fakeWin = Object.assign(new EventEmitter(), {
			isDestroyed: () => false,
			isFocused: () => true,
			isMinimized: () => false,
			restore: () => {},
			show: () => {},
			focus: () => { focusedCount += 1; },
			webContents: {
				send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
			},
		});

		const powerMonitor = Object.assign(new EventEmitter(), {
			getSystemIdleTime: () => 42,
		});

		class FakeNotification extends EventEmitter {
			static isSupported() { return true; }
			opts: { title: string; body: string; silent: boolean };
			constructor(opts: { title: string; body: string; silent: boolean }) {
				super();
				this.opts = opts;
			}
			show() {
				shownNotifications.push(this.opts);
				this.emit("click");
			}
		}

		const trusted = new Set([fakeWin]);
		const guard = createStudyGuard({
			ipcMain: { handle: (ch: string, fn: (e: unknown, p?: unknown) => unknown) => handlers.set(ch, fn) },
			BrowserWindow: {
				fromWebContents: (wc: unknown) => (wc === fakeWin.webContents ? fakeWin : null),
				getAllWindows: () => [fakeWin],
			},
			Notification: FakeNotification,
			powerMonitor,
			trustedAppWindows: trusted,
			trustedSender: () => true,
			getOrigin: () => "http://127.0.0.1:3000",
		});

		guard.attachWindow(fakeWin);
		fakeWin.emit("blur");
		powerMonitor.emit("lock-screen");
		assert.deepEqual(
			sent.map((m) => (m.payload as { type: string }).type),
			["blur", "lock"],
		);

		const snap = handlers.get("lh:study-guard:snapshot")!({ sender: fakeWin.webContents }) as {
			focused: boolean;
			systemIdleSeconds: number;
		};
		assert.equal(snap.focused, true);
		assert.equal(snap.systemIdleSeconds, 42);

		const ok = handlers.get("lh:study-guard:notify")!(
			{ sender: fakeWin.webContents },
			{ title: "Reply ready", body: "Calculus is waiting for you." },
		);
		assert.equal(ok, true);
		assert.equal(shownNotifications.length, 1);
		assert.equal(shownNotifications[0]!.silent, true);
		assert.equal(focusedCount, 1);

		// Untrusted sender must be refused
		assert.throws(() => handlers.get("lh:study-guard:snapshot")!({ sender: {} }));
		guard.dispose();
	});
});
