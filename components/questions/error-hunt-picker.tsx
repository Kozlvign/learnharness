"use client";

/**
 * The error hunt's Acts 1 and 2a (fork, Wave 2 — docs/deep-rigor.md, EH1):
 * the numbered lines to inspect, the "this solution is solid" declaration,
 * and — once a line is picked — the class of its fault. Shared by the
 * teaching dock and the /questions runner; the grade happens elsewhere
 * (question-core `buildAnswer`, questions/grading `gradeAnswer`).
 *
 * Keys (while `keyboard`): 1–9 pick a line, S declares the solution solid.
 * Keys typed into a text field keep their meaning.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";
import { ERROR_HUNT_FAULT_CATEGORIES, type ErrorHuntFaultCategory, type ErrorHuntLine, type ErrorHuntPick } from "@/src/core";

export const FAULT_CATEGORY_LABEL: Record<ErrorHuntFaultCategory, string> = {
	"silent-hypothesis": "Silent hypothesis",
	"logic-quantifier-flip": "Logic or quantifier flip",
	"boundary-edge-case": "Boundary or edge case",
	"bias-confounding": "Bias or confounding",
	"algebraic-execution": "Invalid step",
};

export const FAULT_CATEGORY_HINT: Record<ErrorHuntFaultCategory, string> = {
	"silent-hypothesis": "A domain violation or a hypothesis never checked",
	"logic-quantifier-flip": "A flipped quantifier, a reversed implication, a causal fallacy",
	"boundary-edge-case": "An edge case, an extreme, an off-by-one",
	"bias-confounding": "Selection bias, confounding, an unwarranted extrapolation",
	"algebraic-execution": "An invalid manipulation, code semantics, units",
};

/** Picking a line keeps the category already named for that same line. */
export function pickErrorHuntLine(prev: ErrorHuntPick | null | undefined, index: number): ErrorHuntPick {
	return prev?.kind === "line" && prev.index === index ? prev : { kind: "line", index };
}

const defaultMarkdown = (text: string) => <ToolContentResponse>{text}</ToolContentResponse>;

const isTyping = (t: EventTarget | null) => {
	const el = t as HTMLElement | null;
	return !!el && ((el.tagName === "INPUT" && (el as HTMLInputElement).type !== "range") || el.tagName === "TEXTAREA" || el.isContentEditable);
};

export function ErrorHuntPicker({
	lines,
	pick,
	onPick,
	keyboard = false,
	keyboardEligible,
	disabled = false,
	keysHint = "1–9 · S",
	md = defaultMarkdown,
	className,
}: {
	lines: readonly ErrorHuntLine[];
	pick: ErrorHuntPick | null;
	onPick: (next: ErrorHuntPick) => void;
	/** Arms the 1–9 / S keys (the dock: only while expanded). */
	keyboard?: boolean;
	/** The host's scope check (the dock's interaction layers). */
	keyboardEligible?: () => boolean;
	disabled?: boolean;
	/** The keys the host binds (the /questions runner keeps 7–9 for confidence). */
	keysHint?: string;
	/** Renders a line's Markdown (default: the chat's tool renderer). */
	md?: (text: string) => ReactNode;
	className?: string;
}) {
	const live = useRef({ pick, onPick, keyboardEligible });
	live.current = { pick, onPick, keyboardEligible };
	useEffect(() => {
		if (!keyboard || disabled) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || isTyping(e.target)) return;
			if (live.current.keyboardEligible && !live.current.keyboardEligible()) return;
			if (/^[1-9]$/.test(e.key)) {
				const index = Number(e.key) - 1;
				if (index >= lines.length) return;
				e.preventDefault();
				live.current.onPick(pickErrorHuntLine(live.current.pick, index));
			} else if (e.key === "s" || e.key === "S") {
				e.preventDefault();
				live.current.onPick({ kind: "solid" });
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [keyboard, disabled, lines.length]);

	const rowKeys = (act: () => void) => (e: React.KeyboardEvent) => {
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			e.stopPropagation();
			act();
		}
	};

	return (
		<div data-testid="error-hunt-picker" className={cn("flex flex-col gap-2", className)}>
			<div className="text-xs text-muted-foreground">
				Click the FIRST line where the reasoning breaks — or declare the solution solid.
				<span className="ml-1 text-muted-foreground/70">Keys: {keysHint}</span>
			</div>
			<div role="radiogroup" aria-label="The first broken line" className="flex flex-col gap-1.5">
				{lines.map((line, i) => {
					const selected = pick?.kind === "line" && pick.index === i;
					const act = () => !disabled && onPick(pickErrorHuntLine(pick, i));
					return (
						<div
							key={line.id}
							role="radio"
							aria-checked={selected}
							aria-disabled={disabled || undefined}
							tabIndex={disabled ? -1 : 0}
							data-testid={`error-hunt-line-${i}`}
							onClick={act}
							onKeyDown={rowKeys(act)}
							className={cn(
								"flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-sm outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
								selected ? "border-[color:var(--lh-error)]/60 bg-[color:var(--lh-error)]/5" : "hover:bg-accent/50",
								disabled && "cursor-default opacity-70",
							)}
						>
							<span
								className={cn(
									"mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] leading-none",
									selected ? "bg-[color:var(--lh-error)] text-white" : "bg-muted text-muted-foreground",
								)}
							>
								{line.id}
							</span>
							<span className="min-w-0 flex-1">
								{line.label && <span data-lh-i18n="off" className="mb-0.5 block text-xs font-medium text-muted-foreground">{line.label}</span>}
								<span data-lh-i18n="off">{md(line.content)}</span>
							</span>
						</div>
					);
				})}
				<div
					role="radio"
					aria-checked={pick?.kind === "solid"}
					aria-disabled={disabled || undefined}
					tabIndex={disabled ? -1 : 0}
					data-testid="error-hunt-solid"
					onClick={() => !disabled && onPick({ kind: "solid" })}
					onKeyDown={rowKeys(() => !disabled && onPick({ kind: "solid" }))}
					className={cn(
						"flex cursor-pointer items-center gap-2.5 rounded-lg border border-dashed px-3 py-2 text-sm outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
						pick?.kind === "solid"
							? "border-[color:var(--lh-success)]/60 bg-[color:var(--lh-success)]/10 text-foreground"
							: "text-muted-foreground hover:bg-accent/50",
						disabled && "cursor-default opacity-70",
					)}
				>
					<span className="font-mono text-[11px]">S</span>
					<span>This solution is solid</span>
				</div>
			</div>
			{pick?.kind === "line" && (
				<div data-testid="error-hunt-categories" className="flex flex-col gap-1.5 pt-1">
					<div className="text-xs text-muted-foreground">What kind of fault breaks {lines[pick.index]?.id ?? "it"}?</div>
					<div role="radiogroup" aria-label="The kind of fault" className="flex flex-wrap gap-1.5">
						{ERROR_HUNT_FAULT_CATEGORIES.map((category) => {
							const selected = pick.category === category;
							return (
								<button
									key={category}
									type="button"
									role="radio"
									aria-checked={selected}
									disabled={disabled}
									title={FAULT_CATEGORY_HINT[category]}
									data-testid={`error-hunt-category-${category}`}
									onClick={() => onPick({ kind: "line", index: pick.index, category })}
									className={cn(
										"rounded-full border px-2.5 py-1 text-xs transition-colors",
										selected ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent/50",
									)}
								>
									{FAULT_CATEGORY_LABEL[category]}
								</button>
							);
						})}
					</div>
				</div>
			)}
		</div>
	);
}
