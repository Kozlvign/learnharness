"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 * Settings → Agent controls:
 *  - `GlossaryModelRow`: optional model & thinking level override under Models
 *    (follows the session model when unset, identical to `StudySheetModelRow`).
 *  - `GlossarySettingsGroup`: master toggle + background extractor toggle.
 */
import { useEffect, useRef, useState } from "react";
import type { GlossarySettings } from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { useModelCatalog } from "@/components/model-catalog";
import { prettyModel } from "@/components/usage-format";
import { Hint } from "@/components/ui/hint";
import { SettingsGroup, SettingsMenuTrigger, SettingsRow, Toggle } from "@/components/settings/controls";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { fetchGlossarySettingsApi, saveGlossarySettingsApi } from "./api";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const NO_LEVEL_SESSION = "None — use the session's level";
const NO_LEVEL_MODEL = "None — use the model's own level";

export function GlossaryModelRow() {
	const { catalog: body } = useModelCatalog();
	const catalog = body?.models;
	const [settings, setSettings] = useState<GlossarySettings | null>(null);
	const [failed, setFailed] = useState<"load" | "save" | null>(null);
	const [openMenu, setOpenMenu] = useState<"model" | "thinking" | null>(null);
	const anchorRef = useRef<HTMLSpanElement>(null);
	const interactions = useInteractionLayers();

	useEffect(() => {
		let cancelled = false;
		fetchGlossarySettingsApi()
			.then((value) => { if (!cancelled) setSettings(value); })
			.catch(() => { if (!cancelled) setFailed("load"); });
		return () => { cancelled = true; };
	}, []);

	useEffect(() => {
		if (openMenu === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>(`[data-testid="glossary-${openMenu}-menu"]`))) return;
			const target = e.target as Node;
			if (anchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) setOpenMenu(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [openMenu, interactions]);

	const save = (patch: { model?: { provider: string; id: string } | null; thinkingLevel?: GlossarySettings["thinkingLevel"] | null }) => {
		setOpenMenu(null);
		saveGlossarySettingsApi(patch)
			.then((stored) => { setSettings(stored); setFailed(null); })
			.catch(() => setFailed("save"));
	};

	const model = settings?.model;
	const thinking = settings?.thinkingLevel ?? "";
	const chosen = model ? catalog?.find((m) => m.id === model.id && m.provider === model.provider) : undefined;
	const noLevel = model ? NO_LEVEL_MODEL : NO_LEVEL_SESSION;
	const levels = [noLevel, ...(chosen ? chosen.supportedLevels.map(String) : [...THINKING_LEVELS])];

	const modelTrigger = (
		<SettingsMenuTrigger
			value={settings === null ? "…" : model ? prettyModel(model.id) : "—"}
			aria-label="Glossary model"
			aria-expanded={openMenu === "model"}
			data-testid="glossary-model"
			disabled={settings === null}
			onClick={() => setOpenMenu(openMenu === "model" ? null : "model")}
			className="min-w-20"
		/>
	);

	return (
		<SettingsRow
			label="Glossary"
			hint={
				failed === "save"
					? <span role="alert" className="text-error">Could not save this setting.</span>
					: failed === "load"
						? <span role="status" className="text-error">Could not load this setting.</span>
						: "Optional: runs the background glossary extractor and selection definitions on another model than the session's"
			}
			testid="glossary-model-row"
		>
			<span ref={anchorRef} className="relative flex items-center gap-2">
				{model ? <Hint label={`${model.provider}:${model.id}`}>{modelTrigger}</Hint> : modelTrigger}
				<SettingsMenuTrigger
					value={settings === null ? "…" : thinking || "—"}
					aria-label="Glossary thinking"
					aria-expanded={openMenu === "thinking"}
					data-testid="glossary-thinking"
					disabled={settings === null}
					onClick={() => setOpenMenu(openMenu === "thinking" ? null : "thinking")}
				/>
				{openMenu === "model" && settings && (
					<MenuShell
						preferredSide="down"
						anchorTestid="glossary-model"
						testid="glossary-model-menu"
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
								onPick: () => save({ model: null }),
							}}
							onPick={(entry) => {
								const level = settings.thinkingLevel && entry.supportedLevels.map(String).includes(settings.thinkingLevel)
									? settings.thinkingLevel
									: null;
								save({ model: { provider: entry.provider, id: entry.id }, thinkingLevel: level });
							}}
							footer={catalog && catalog.length === 0 ? "No models — add a provider key in Providers" : "Runs background glossary extraction and selection definitions"}
						/>
					</MenuShell>
				)}
				{openMenu === "thinking" && settings && (
					<MenuShell
						preferredSide="down"
						anchorTestid="glossary-thinking"
						testid="glossary-thinking-menu"
						onClose={() => { setOpenMenu(null); return "closed"; }}
						menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
					>
						<ThinkingMenuList
							levels={levels}
							effectiveLevel={thinking || noLevel}
							onPick={(level) => {
								save({ thinkingLevel: level === noLevel ? null : (level as NonNullable<GlossarySettings["thinkingLevel"]>) });
							}}
						/>
					</MenuShell>
				)}
			</span>
		</SettingsRow>
	);
}

export function GlossarySettingsGroup() {
	const [settings, setSettings] = useState<GlossarySettings | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		fetchGlossarySettingsApi()
			.then((value) => { if (!cancelled) setSettings(value); })
			.catch(() => { if (!cancelled) setFailed(true); });
		return () => { cancelled = true; };
	}, []);

	const update = (patch: Partial<Pick<GlossarySettings, "enabled" | "backgroundExtractor">>) => {
		if (!settings) return;
		const optimistic = { ...settings, ...patch };
		setSettings(optimistic);
		setFailed(false);
		saveGlossarySettingsApi(patch)
			.then((stored) => setSettings(stored))
			.catch(() => setFailed(true));
	};

	const enabled = settings?.enabled ?? true;
	const backgroundExtractor = settings?.backgroundExtractor ?? true;

	return (
		<SettingsGroup label="Glossary" testid="group-glossary">
			<SettingsRow
				label="Living glossary"
				hint={
					failed
						? <span role="alert" className="text-error">Could not save this setting.</span>
						: "Mark glossary terms in tutor replies, enable the tutor's glossary tool and allow adding selections"
				}
				testid="glossary-enabled-row"
			>
				<Toggle
					checked={enabled}
					disabled={settings === null}
					label="Living glossary"
					onChange={(next) => update({ enabled: next })}
				/>
			</SettingsRow>
			<SettingsRow
				label="Background extraction"
				hint="Extract missed key terms after each turn in the background"
				testid="glossary-extractor-row"
			>
				<Toggle
					checked={backgroundExtractor}
					disabled={settings === null || !enabled}
					label="Background extraction"
					onChange={(next) => update({ backgroundExtractor: next })}
				/>
			</SettingsRow>
		</SettingsGroup>
	);
}
