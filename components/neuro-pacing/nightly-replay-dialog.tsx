"use client";
/**
 * The nightly 3-minute replay (fork, Wave 3 — Pillar 3.4b): 3–5 cards in
 * sequence, each a closed-memory prompt on a generator learned or repaired
 * today. Space reveals, 1 marks "came at once", 2 "review tomorrow" (a light
 * priority in tomorrow's replay; never a stage change). Zero tokens.
 */
import { useEffect, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import type { NightlyMark, NightlyReplayPackage } from "@/src/core";
import { Button } from "@/components/ui/button";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";

const REASON_LABEL = {
	new: "New today",
	repaired: "Repaired today",
	progressed: "Grew today",
	flagged: "Flagged yesterday",
} as const;

export function NightlyReplayDialog({
	replay,
	onFinish,
	onClose,
}: {
	replay: NightlyReplayPackage;
	onFinish(marks: Record<string, NightlyMark>): void;
	onClose(): void;
}) {
	const [index, setIndex] = useState(0);
	const [revealed, setRevealed] = useState(false);
	const [marks, setMarks] = useState<Record<string, NightlyMark>>({});
	const rootRef = useRef<HTMLDivElement>(null);
	const item = replay.items[index] ?? null;
	const done = index >= replay.items.length;

	useEffect(() => {
		rootRef.current?.focus();
	}, []);

	const mark = (value: NightlyMark) => {
		if (!item) return;
		const next = { ...marks, [item.entityKey]: value };
		setMarks(next);
		setRevealed(false);
		setIndex((current) => current + 1);
		if (index + 1 >= replay.items.length) onFinish(next);
	};

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.key === "Escape") {
			event.preventDefault();
			onClose();
			return;
		}
		if (done || event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.key === " " && !revealed) {
			event.preventDefault();
			setRevealed(true);
		} else if (revealed && event.key === "1") {
			event.preventDefault();
			mark("clear");
		} else if (revealed && event.key === "2") {
			event.preventDefault();
			mark("review");
		}
	};

	return (
		<div style={{ zIndex: INTERACTION_LAYER_Z_BASE + 30 }} className="lh-no-drag fixed inset-0 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm">
			<div
				ref={rootRef}
				role="dialog"
				aria-modal="true"
				aria-label="Nightly 3-minute replay"
				tabIndex={-1}
				onKeyDown={onKeyDown}
				data-testid="nightly-replay-dialog"
				className="relative w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-xl outline-none"
			>
				<button type="button" aria-label="Close" onClick={onClose} className="absolute top-3 right-3 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
					<XIcon className="size-4" />
				</button>
				<p className="text-xs text-muted-foreground tabular-nums">
					Nightly replay · {Math.min(index + 1, replay.items.length)}/{replay.items.length}
				</p>
				{done || !item ? (
					<div className="py-6 text-center">
						<p className="text-sm">Done. Let it settle overnight.</p>
						<Button size="sm" variant="outline" className="mt-4" onClick={onClose}>
							Close
						</Button>
					</div>
				) : (
					<div className="mt-3 space-y-3">
						<p className="text-[11px] uppercase tracking-wide text-muted-foreground">{REASON_LABEL[item.reason]}</p>
						<p className="text-base leading-snug" data-lh-i18n="off">
							{item.title}
						</p>
						<p className="text-sm text-muted-foreground">{item.prompt}</p>
						{revealed ? (
							<div className="space-y-2 rounded-lg bg-muted/40 p-3 text-sm" data-testid="nightly-reveal">
								{item.reveal && <p data-lh-i18n="off">{item.reveal}</p>}
								{item.generates.length > 0 && (
									<p className="text-xs text-muted-foreground">
										It generates: <span data-lh-i18n="off">{item.generates.join(" · ")}</span>
									</p>
								)}
								<div className="flex gap-2 pt-1">
									<Button size="sm" variant="outline" onClick={() => mark("clear")} data-testid="nightly-clear">
										Came at once <kbd className="ml-1 text-[10px] text-muted-foreground">1</kbd>
									</Button>
									<Button size="sm" variant="ghost" onClick={() => mark("review")} data-testid="nightly-review">
										Review tomorrow <kbd className="ml-1 text-[10px] text-muted-foreground">2</kbd>
									</Button>
								</div>
							</div>
						) : (
							<Button size="sm" variant="outline" onClick={() => setRevealed(true)} data-testid="nightly-reveal-button">
								Reveal <kbd className="ml-1 text-[10px] text-muted-foreground">Space</kbd>
							</Button>
						)}
					</div>
				)}
			</div>
		</div>
	);
}
