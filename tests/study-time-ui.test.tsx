// Fork: study time (docs/study-time.md). UI render pins for the timer pill,
// reconciliation card, statistics modal tabs, Settings → Study time section,
// and keyboard registry entries.
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	DEFAULT_STUDY_TIME_SETTINGS,
	GENERAL_STUDY_CONTEXT,
	KEYBOARD_ACTIONS,
	computeStudyStats,
	idleStudyTimer,
	type ActiveStudyTimer,
	type StudyBlockRecord,
	type StudyTimeSettings,
} from "../src/core/index.ts";
import { StudyTimerPillView, type StudyTimerPillViewProps } from "../components/study-time/timer-pill.tsx";
import { StudyStatsDialogBody, type StudyStatsDialogBodyProps } from "../components/study-time/stats-dialog.tsx";
import { StudyTimeSettingsView } from "../components/study-time/study-time-settings.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const renderPill = (props: StudyTimerPillViewProps) =>
	renderToStaticMarkup(
		<InteractionLayersProvider>
			<StudyTimerPillView {...props} />
		</InteractionLayersProvider>,
	);

const noop = () => {};
const asyncNoop = async () => {};

function pillProps(over: Partial<StudyTimerPillViewProps> = {}): StudyTimerPillViewProps {
	return {
		variant: "topbar",
		timer: idleStudyTimer(DEFAULT_STUDY_TIME_SETTINGS),
		settings: DEFAULT_STUDY_TIME_SETTINGS,
		todayTotalMs: 0,
		sittingElapsedMs: 0,
		breakRemainingMs: 0,
		routeContext: GENERAL_STUDY_CONTEXT,
		folders: [{ id: "f1", name: "Calculus" }],
		popoverOpen: false,
		onTogglePopover: noop,
		onClosePopover: noop,
		onStart: noop,
		onPause: noop,
		onResume: noop,
		onStop: noop,
		onToggleOffScreen: noop,
		onSetSoftGoal: noop,
		onStartBreak: noop,
		onEndBreak: noop,
		onReconcileAway: noop,
		onSwitchFolder: noop,
		onOpenStats: noop,
		...over,
	};
}

function sampleStats() {
	const start = new Date(2026, 10, 28, 10, 0, 0).toISOString();
	const end = new Date(2026, 10, 28, 10, 45, 0).toISOString();
	const blocks: StudyBlockRecord[] = [
		{
			id: "stb_1",
			startedAt: start,
			endedAt: end,
			durationMs: 45 * 60_000,
			kind: "teach",
			chatId: "chat_1",
			chatTitle: "Limits",
			folderId: "f1",
			folderName: "Calculus",
			source: "timer",
			createdAt: start,
			updatedAt: end,
		},
	];
	return computeStudyStats({
		blocks,
		granularity: "week",
		anchorDayKey: "2026-11-28",
		todayDayKey: "2026-11-28",
		settings: DEFAULT_STUDY_TIME_SETTINGS,
		activity: { problemsConcluded: 5, problemsSolved: 4, propositionsAdded: 7, ankiCardsCreated: 3 },
		meta: {
			folders: [{ id: "f1", name: "Calculus" }],
			sessions: [{ id: "chat_1", title: "Limits", kind: "teach", folderId: "f1", folderName: "Calculus" }],
		},
	});
}

function statsProps(over: Partial<StudyStatsDialogBodyProps> = {}): StudyStatsDialogBodyProps {
	return {
		stats: sampleStats(),
		loading: false,
		error: null,
		granularity: "week",
		anchorDayKey: "2026-11-28",
		tab: "overview",
		stackMode: "kind",
		onGranularityChange: noop,
		onStepPeriod: noop,
		onJumpToday: noop,
		onTabChange: noop,
		onStackModeChange: noop,
		onOpenSettings: noop,
		onClose: noop,
		onCreateManual: asyncNoop,
		onUpdateBlock: asyncNoop,
		onDeleteBlock: asyncNoop,
		...over,
	};
}

describe("StudyTimerPillView", () => {
	it("shows calm minutes without seconds by default, switches to seconds or hidden, and renders off-screen badge", () => {
		const running: ActiveStudyTimer = {
			...idleStudyTimer(DEFAULT_STUDY_TIME_SETTINGS),
			status: "running",
			startedAt: new Date(2026, 10, 28, 10, 0, 0).toISOString(),
			offScreen: true,
			softGoalMinutes: 25,
		};

		const htmlMin = renderPill(pillProps({ timer: running, sittingElapsedMs: 35 * 60_000 + 19_000 }));
		assert.match(htmlMin, />35m</);
		assert.doesNotMatch(htmlMin, /35:19/);
		assert.match(htmlMin, /data-testid="study-timer-offscreen-badge"/);

		const htmlSec = renderPill(
			pillProps({
				timer: running,
				settings: { ...DEFAULT_STUDY_TIME_SETTINGS, displayMode: "seconds" },
				sittingElapsedMs: 35 * 60_000 + 19_000,
			}),
		);
		assert.match(htmlSec, />35:19</);

		const htmlHidden = renderPill(
			pillProps({
				timer: running,
				settings: { ...DEFAULT_STUDY_TIME_SETTINGS, displayMode: "hidden" },
				sittingElapsedMs: 35 * 60_000 + 19_000,
			}),
		);
		assert.match(htmlHidden, />Studying</);
	});

	it("renders calm away reconciliation actions when pendingAway is present", () => {
		const pausedAway: ActiveStudyTimer = {
			...idleStudyTimer(DEFAULT_STUDY_TIME_SETTINGS),
			status: "paused",
			pauseReason: "away",
			pendingAway: {
				startedAt: new Date(2026, 10, 28, 14, 12, 0).toISOString(),
				endedAt: new Date(2026, 10, 28, 14, 30, 0).toISOString(),
				reason: "away",
				context: GENERAL_STUDY_CONTEXT,
			},
		};
		const html = renderPill(pillProps({ timer: pausedAway }));
		assert.match(html, /data-testid="study-timer-reconcile"/);
		assert.match(html, /Away for 18m/);
		assert.match(html, /data-testid="reconcile-discard"/);
		assert.match(html, /data-testid="reconcile-keep"/);
		assert.match(html, /data-testid="reconcile-adjust"/);
	});

	it("names inactive and locked-screen away time by how long it lasted", () => {
		const awayFor = (reason: "idle" | "sleep"): ActiveStudyTimer => ({
			...idleStudyTimer(DEFAULT_STUDY_TIME_SETTINGS),
			status: "paused",
			pauseReason: reason,
			pendingAway: {
				startedAt: new Date(2026, 10, 28, 14, 0, 0).toISOString(),
				endedAt: new Date(2026, 10, 28, 14, 40, 0).toISOString(),
				reason,
				context: GENERAL_STUDY_CONTEXT,
			},
		});
		assert.match(renderPill(pillProps({ timer: awayFor("idle") })), /Inactive for 40m/);
		assert.match(renderPill(pillProps({ timer: awayFor("sleep") })), /Screen locked for 40m/);
	});

	it("renders popover controls including off-screen toggle, soft goals, breaks, and statistics entry", () => {
		const html = renderPill(pillProps({ popoverOpen: true, todayTotalMs: 50 * 60_000 }));
		assert.match(html, /data-testid="study-timer-popover"/);
		assert.match(html, /data-testid="study-timer-start"/);
		assert.match(html, /data-testid="study-timer-offscreen-toggle"/);
		assert.match(html, /Soft block goal/);
		assert.match(html, /data-testid="study-timer-break-5"/);
		assert.match(html, /data-testid="study-timer-open-stats"/);
	});
});

describe("StudyStatsDialogBody", () => {
	it("renders Overview, Patterns, and History tabs cleanly", () => {
		const overview = renderToStaticMarkup(<StudyStatsDialogBody {...statsProps({ tab: "overview" })} />);
		assert.match(overview, /data-testid="study-stats-dialog"/);
		assert.match(overview, /data-testid="study-bar-chart"/);
		assert.match(overview, /data-testid="study-activity-summary"/);
		assert.match(overview, /45m/);
		assert.match(overview, /Calculus/);
		assert.match(overview, /Limits/);

		const patterns = renderToStaticMarkup(<StudyStatsDialogBody {...statsProps({ tab: "patterns" })} />);
		assert.match(patterns, /data-testid="study-heatmap"/);
		assert.match(patterns, /data-testid="study-time-of-day"/);
		assert.match(patterns, /Morning/);

		const log = renderToStaticMarkup(<StudyStatsDialogBody {...statsProps({ tab: "log" })} />);
		assert.match(log, /data-testid="study-add-manual-toggle"/);
		assert.match(log, /data-testid="study-export-csv"/);
		assert.match(log, /data-testid="study-export-json"/);
		assert.match(log, /data-testid="study-blocks-list"/);
	});
});

describe("StudyTimeSettingsView & registration", () => {
	it("renders all settings groups with sound off by default and dims dependent rows", () => {
		const custom: StudyTimeSettings = {
			...DEFAULT_STUDY_TIME_SETTINGS,
			autoPauseOnAway: false,
			autoPauseOnIdle: false,
		};
		const html = renderToStaticMarkup(<StudyTimeSettingsView settings={custom} onPatch={noop} />);
		assert.match(html, /Start automatically in sessions/);
		assert.match(html, /Clock display/);
		assert.match(html, /Focus guard/);
		assert.match(html, /Gentle low-tone sound/);
		assert.match(html, /data-testid="study-test-sound"/);
		assert.match(html, /Study day starts at/);
		assert.match(html, /opacity-40/);
	});

	it("registers Settings → Study time section and keyboard shortcuts", () => {
		const navHtml = renderToStaticMarkup(<SettingsDialogBody onClose={noop} />);
		assert.match(navHtml, /data-testid="settings-nav-study-time"/);

		const toggle = KEYBOARD_ACTIONS.find((a) => a.id === "toggle-study-timer");
		const stats = KEYBOARD_ACTIONS.find((a) => a.id === "open-study-stats");
		assert.equal(toggle?.binding, "mod+shift+t");
		assert.equal(stats?.binding, "mod+shift+e");
	});
});
