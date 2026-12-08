"use client";
/**
 * Fork: question bank Settings → Agent controls (docs/questions-and-mastery.md — M3):
 *  - `QuestionBankModelRow`: optional model & thinking level override under Models
 *    (follows the Strong slot when unset).
 *  - `QuestionBankSettingsGroup`: require confidence + auto-capture session mistakes.
 */
import { useEffect, useRef, useState } from "react";
import type { MasterySettings, QuestionBankSettings } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { useModelCatalog } from "@/components/model-catalog";
import { prettyModel } from "@/components/usage-format";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { SettingsGroup, SettingsMenuTrigger, SettingsRow, Toggle } from "@/components/settings/controls";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { fetchQuestionSettingsApi, saveQuestionSettingsApi } from "./api";
import { fetchMasteryOverview, resetMasteryApi, saveMasterySettingsApi, syncMasteryApi } from "@/components/mastery/api";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const NO_LEVEL_SLOT = "None — use the Strong slot's level";
const NO_LEVEL_MODEL = "None — use the model's own level";

export function QuestionBankModelRow() {
	const { catalog: body } = useModelCatalog();
	const catalog = body?.models;
	const [settings, setSettings] = useState<QuestionBankSettings | null>(null);
	const [failed, setFailed] = useState<"load" | "save" | null>(null);
	const [openMenu, setOpenMenu] = useState<"model" | "thinking" | null>(null);
	const anchorRef = useRef<HTMLSpanElement>(null);
	const interactions = useInteractionLayers();

	useEffect(() => {
		let cancelled = false;
		fetchQuestionSettingsApi()
			.then((value) => { if (!cancelled) setSettings(value); })
			.catch(() => { if (!cancelled) setFailed("load"); });
		return () => { cancelled = true; };
	}, []);

	useEffect(() => {
		if (openMenu === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>(`[data-testid="questions-${openMenu}-menu"]`))) return;
			const target = e.target as Node;
			if (anchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) setOpenMenu(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [openMenu, interactions]);

	const save = (patch: { model?: { provider: string; id: string } | null; thinkingLevel?: QuestionBankSettings["thinkingLevel"] | null }) => {
		setOpenMenu(null);
		saveQuestionSettingsApi(patch)
			.then((res) => { setSettings(res.settings); setFailed(null); })
			.catch(() => setFailed("save"));
	};

	const model = settings?.model;
	const thinking = settings?.thinkingLevel ?? "";
	const chosen = model ? catalog?.find((m) => m.id === model.id && m.provider === model.provider) : undefined;
	const noLevel = model ? NO_LEVEL_MODEL : NO_LEVEL_SLOT;
	const levels = [noLevel, ...(chosen ? chosen.supportedLevels.map(String) : [...THINKING_LEVELS])];

	const modelTrigger = (
		<SettingsMenuTrigger
			value={settings === null ? "…" : model ? prettyModel(model.id) : "—"}
			aria-label="Question bank model"
			aria-expanded={openMenu === "model"}
			data-testid="questions-model"
			disabled={settings === null}
			onClick={() => setOpenMenu(openMenu === "model" ? null : "model")}
			className="min-w-20"
		/>
	);

	return (
		<SettingsRow
			label="Question bank"
			hint={
				failed === "save"
					? <span role="alert" className="text-error">Could not save this setting.</span>
					: failed === "load"
						? <span role="status" className="text-error">Could not load this setting.</span>
						: "Optional: runs PDF extraction, Commit & Check generation, open-answer grading and question side-chat on another model than the Strong slot"
			}
			testid="questions-model-row"
		>
			<span ref={anchorRef} className="relative flex items-center gap-2">
				{model ? <Hint label={`${model.provider}:${model.id}`}>{modelTrigger}</Hint> : modelTrigger}
				<SettingsMenuTrigger
					value={settings === null ? "…" : thinking || "—"}
					aria-label="Question bank thinking"
					aria-expanded={openMenu === "thinking"}
					data-testid="questions-thinking"
					disabled={settings === null}
					onClick={() => setOpenMenu(openMenu === "thinking" ? null : "thinking")}
				/>
				{openMenu === "model" && settings && (
					<MenuShell
						preferredSide="down"
						anchorTestid="questions-model"
						testid="questions-model-menu"
						onClose={() => { setOpenMenu(null); return "closed"; }}
						menuClass="flex w-[22rem] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					>
						<ModelMenuList
							models={catalog ?? undefined}
							effectiveId={model?.id ?? ""}
							effectiveProvider={model?.provider ?? ""}
							none={{
								label: "None — use the Strong slot",
								selected: !model,
								onPick: () => save({ model: null }),
							}}
							onPick={(entry) => {
								const level = settings.thinkingLevel && entry.supportedLevels.map(String).includes(settings.thinkingLevel)
									? settings.thinkingLevel
									: null;
								save({ model: { provider: entry.provider, id: entry.id }, thinkingLevel: level });
							}}
							footer={catalog && catalog.length === 0 ? "No models — add a provider key in Providers" : "Runs PDF extraction, question generation, AI grading and side-chat"}
						/>
					</MenuShell>
				)}
				{openMenu === "thinking" && settings && (
					<MenuShell
						preferredSide="down"
						anchorTestid="questions-thinking"
						testid="questions-thinking-menu"
						onClose={() => { setOpenMenu(null); return "closed"; }}
						menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					>
						<ThinkingMenuList
							levels={levels}
							effectiveLevel={thinking || noLevel}
							onPick={(level) => {
								save({ thinkingLevel: level === noLevel ? null : (level as NonNullable<QuestionBankSettings["thinkingLevel"]>) });
							}}
						/>
					</MenuShell>
				)}
			</span>
		</SettingsRow>
	);
}

export function QuestionBankSettingsGroup() {
	const [settings, setSettings] = useState<QuestionBankSettings | null>(null);
	const [mastery, setMastery] = useState<MasterySettings | null>(null);
	const [failed, setFailed] = useState(false);
	const [masteryStatus, setMasteryStatus] = useState<string | null>(null);
	const [busyMastery, setBusyMastery] = useState(false);
	const [confirmReset, setConfirmReset] = useState(false);

	useEffect(() => {
		let cancelled = false;
		fetchQuestionSettingsApi()
			.then((value) => { if (!cancelled) setSettings(value); })
			.catch(() => { if (!cancelled) setFailed(true); });
		fetchMasteryOverview()
			.then((value) => { if (!cancelled) setMastery(value.settings); })
			.catch(() => {});
		return () => { cancelled = true; };
	}, []);

	const update = (patch: Partial<Pick<QuestionBankSettings, "requireConfidence" | "autoCaptureMistakes">>) => {
		if (!settings) return;
		const optimistic = { ...settings, ...patch };
		setSettings(optimistic);
		setFailed(false);
		saveQuestionSettingsApi(patch)
			.then((res) => setSettings(res.settings))
			.catch(() => setFailed(true));
	};

	const updateMastery = (enabled: boolean) => {
		if (!mastery) return;
		setMastery({ enabled });
		setMasteryStatus(null);
		saveMasterySettingsApi({ enabled })
			.then((res) => setMastery(res.settings))
			.catch(() => setMasteryStatus("Could not save mastery setting."));
	};

	const resyncMastery = async () => {
		if (busyMastery) return;
		setBusyMastery(true);
		setMasteryStatus(null);
		setConfirmReset(false);
		try {
			const res = await syncMasteryApi({ force: true });
			setMasteryStatus(`Synced (${res.eventCount} events in ledger).`);
		} catch (err) {
			setMasteryStatus(err instanceof Error ? err.message : "Could not sync mastery ledger.");
		} finally {
			setBusyMastery(false);
		}
	};

	const resetMastery = async () => {
		if (busyMastery) return;
		if (!confirmReset) {
			setConfirmReset(true);
			return;
		}
		setBusyMastery(true);
		setMasteryStatus(null);
		setConfirmReset(false);
		try {
			await resetMasteryApi();
			setMasteryStatus("Mastery history cleared. New work will start fresh.");
		} catch (err) {
			setMasteryStatus(err instanceof Error ? err.message : "Could not reset mastery ledger.");
		} finally {
			setBusyMastery(false);
		}
	};

	return (
		<SettingsGroup label="Questions & Mastery" testid="group-questions">
			<SettingsRow
				label="Ask how sure I am before every answer"
				hint={
					failed
						? <span role="alert" className="text-error">Could not save this setting.</span>
						: "Require guess / unsure / certain before confirming answers in the question bank"
				}
				testid="questions-confidence-row"
			>
				<Toggle
					checked={settings?.requireConfidence ?? false}
					disabled={settings === null}
					label="Ask how sure I am before every answer"
					onChange={(next) => update({ requireConfidence: next })}
				/>
			</SettingsRow>
			<SettingsRow
				label="Auto-capture mistakes from lessons and practice"
				hint="Automatically save missed teach checks and struggled practice problems into the Session mistakes notebook"
				testid="questions-autocapture-row"
			>
				<Toggle
					checked={settings?.autoCaptureMistakes ?? false}
					disabled={settings === null}
					label="Auto-capture mistakes from lessons and practice"
					onChange={(next) => update({ autoCaptureMistakes: next })}
				/>
			</SettingsRow>
			<SettingsRow
				label="Track mastery automatically"
				hint="Record learning evidence from lessons, practice, question bank runs and flashcards into your mastery ledger"
				testid="mastery-enabled-row"
			>
				<Toggle
					checked={mastery?.enabled ?? true}
					disabled={mastery === null}
					label="Track mastery automatically"
					onChange={updateMastery}
				/>
			</SettingsRow>
			<SettingsRow
				label="Mastery history"
				hint={
					masteryStatus
						? <span role="status">{masteryStatus}</span>
						: "Backfill existing sessions into the ledger or clear history to start fresh"
				}
				testid="mastery-history-row"
			>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="button" size="sm" variant="outline" disabled={busyMastery} onClick={() => void resyncMastery()}>
						Resync history
					</Button>
					<Button
						type="button"
						size="sm"
						variant={confirmReset ? "destructive" : "outline"}
						disabled={busyMastery}
						onClick={() => void resetMastery()}
					>
						{confirmReset ? "Confirm reset" : "Reset history"}
					</Button>
				</div>
			</SettingsRow>
		</SettingsGroup>
	);
}
