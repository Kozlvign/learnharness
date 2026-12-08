"use client";
/**
 * Fork: study sheets (docs/study-sheets.md). The study sheets' row in
 * Settings → Agent → Models: an optional model and thinking level for the
 * sheet writer. Unset ("—", the Agent section's language for no pick) it
 * follows the session, like the extractor: the model of the session the
 * node came from (Strong for imported notes).
 * The override lives in `<data>/study-sheets/settings.json`, apart from
 * upstream's settings record (GET/PUT /api/study-sheets/settings).
 */
import { useEffect, useRef, useState } from "react";
import type { StudySheetSettings } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { useModelCatalog } from "@/components/model-catalog";
import { prettyModel } from "@/components/usage-format";
import { Hint } from "@/components/ui/hint";
import { SettingsMenuTrigger, SettingsRow, Toggle } from "@/components/settings/controls";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { fetchStudySheetSettings, saveStudySheetSettings } from "./api";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** The thinking menu's first row: no level of its own. */
const NO_LEVEL_SESSION = "None — use the session's level";
const NO_LEVEL_MODEL = "None — use the model's own level";

export function StudySheetModelRow() {
	const { catalog: body } = useModelCatalog();
	const catalog = body?.models;
	const [settings, setSettings] = useState<StudySheetSettings | null>(null);
	/** A failed read shows quietly; a failed save is announced. */
	const [failed, setFailed] = useState<"load" | "save" | null>(null);
	const [openMenu, setOpenMenu] = useState<"model" | "thinking" | null>(null);
	const anchorRef = useRef<HTMLSpanElement>(null);
	const interactions = useInteractionLayers();

	useEffect(() => {
		let cancelled = false;
		fetchStudySheetSettings()
			.then((value) => { if (!cancelled) setSettings(value); })
			.catch(() => { if (!cancelled) setFailed("load"); });
		return () => { cancelled = true; };
	}, []);

	// The Agent section's dropdown contract: a click elsewhere in the dialog
	// closes the menu; a click outside the dialog is the dialog's to handle.
	useEffect(() => {
		if (openMenu === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>(`[data-testid="study-sheet-${openMenu}-menu"]`))) return;
			const target = e.target as Node;
			if (anchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) setOpenMenu(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [openMenu, interactions]);

	const save = (next: StudySheetSettings) => {
		setSettings(next);
		setOpenMenu(null);
		saveStudySheetSettings(next)
			.then((stored) => { setSettings(stored); setFailed(null); })
			.catch(() => setFailed("save"));
	};

	const model = settings?.model;
	const thinking = settings?.thinkingLevel ?? "";
	const chosen = model ? catalog?.find((m) => m.id === model.id && m.provider === model.provider) : undefined;
	const noLevel = model ? NO_LEVEL_MODEL : NO_LEVEL_SESSION;
	const levels = [noLevel, ...(chosen ? chosen.supportedLevels.map(String) : THINKING_LEVELS)];
	const modelTrigger = (
		<SettingsMenuTrigger
			// "…" until the stored override is known: "—" would claim none.
			value={settings === null ? "…" : model ? prettyModel(model.id) : "—"}
			aria-label="Study sheets model"
			aria-expanded={openMenu === "model"}
			data-testid="study-sheet-model"
			disabled={settings === null}
			onClick={() => setOpenMenu(openMenu === "model" ? null : "model")}
			className="min-w-20"
		/>
	);
	const autoRefresh = settings?.autoRefreshOnReencounter === true;
	const keepAuto = autoRefresh ? { autoRefreshOnReencounter: true as const } : {};
	return (
		<>
		<SettingsRow
			label="Study sheets"
			hint={failed === "save"
				? <span role="alert" className="text-error">Could not save this setting.</span>
				: failed === "load"
					? <span role="status" className="text-error">Could not load this setting.</span>
					: "Optional: writes each node's study sheet on another model than the session's"}
			testid="study-sheet-model-row"
		>
			<span ref={anchorRef} className="relative flex items-center gap-2">
				{model ? <Hint label={`${model.provider}:${model.id}`}>{modelTrigger}</Hint> : modelTrigger}
				<SettingsMenuTrigger
					value={settings === null ? "…" : thinking || "—"}
					aria-label="Study sheets thinking"
					aria-expanded={openMenu === "thinking"}
					data-testid="study-sheet-thinking"
					disabled={settings === null}
					onClick={() => setOpenMenu(openMenu === "thinking" ? null : "thinking")}
					className="w-20"
				/>
				{openMenu === "model" && settings && (
					<MenuShell
						preferredSide="down"
						anchorTestid="study-sheet-model"
						testid="study-sheet-model-menu"
						onClose={() => { setOpenMenu(null); return "closed"; }}
						menuClass="flex w-[22rem] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					>
						<ModelMenuList
							models={catalog ?? undefined}
							effectiveId={model?.id ?? ""}
							effectiveProvider={model?.provider ?? ""}
							none={{
								label: "None — use the session's model",
								selected: !model,
								onPick: () => save({ ...(settings.thinkingLevel ? { thinkingLevel: settings.thinkingLevel } : {}), ...keepAuto }),
							}}
							onPick={(entry) => {
								const level = settings.thinkingLevel && entry.supportedLevels.map(String).includes(settings.thinkingLevel)
									? settings.thinkingLevel
									: undefined;
								save({ model: { provider: entry.provider, id: entry.id }, ...(level ? { thinkingLevel: level } : {}), ...keepAuto });
							}}
							footer={catalog && catalog.length === 0 ? "No models — add a provider key in Providers" : "Writes the study sheets of new nodes"}
						/>
					</MenuShell>
				)}
				{openMenu === "thinking" && settings && (
					<MenuShell
						preferredSide="down"
						anchorTestid="study-sheet-thinking"
						testid="study-sheet-thinking-menu"
						onClose={() => { setOpenMenu(null); return "closed"; }}
						menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					>
						<ThinkingMenuList
							levels={levels}
							effectiveLevel={thinking || noLevel}
							onPick={(level) => save({
								...(settings.model ? { model: settings.model } : {}),
								...(level === noLevel ? {} : { thinkingLevel: level as NonNullable<StudySheetSettings["thinkingLevel"]> }),
								...keepAuto,
							})}
						/>
					</MenuShell>
				)}
			</span>
		</SettingsRow>
		<SettingsRow
			label="Auto-refresh study sheets"
			hint="Rewrite existing study sheets automatically in the background when an idea reappears in a later session"
			testid="study-sheet-autorefresh-row"
		>
			<Toggle
				checked={autoRefresh}
				label="auto-refresh study sheets"
				disabled={settings === null}
				onChange={(on) => save({
					...(settings?.model ? { model: settings.model } : {}),
					...(settings?.thinkingLevel ? { thinkingLevel: settings.thinkingLevel } : {}),
					...(on ? { autoRefreshOnReencounter: true } : {}),
				})}
			/>
		</SettingsRow>
		</>
	);
}
