"use client";
/**
 * Wakeful rest (fork, Wave 3 — Pillar 3.4b): the dismissible invitation at
 * a natural boundary, and the calm rest itself — no text to read, no new
 * stimulus, a near-still breathing circle and a quiet countdown, then back
 * exactly where the learner was. The study timer keeps running: a rest this
 * short is part of studying.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";

export function WakefulRestInvite({ seconds, onAccept, onSkip }: { seconds: number; onAccept(): void; onSkip(): void }) {
	return (
		<div
			role="status"
			data-testid="wakeful-rest-invite"
			style={{ zIndex: INTERACTION_LAYER_Z_BASE + 15 }}
			className="lh-no-drag fixed bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-full border border-border bg-card/95 px-4 py-2 text-xs shadow-lg backdrop-blur"
		>
			<span className="text-muted-foreground">A good moment for a {seconds}s rest: eyes off the screen, nothing new.</span>
			<Button size="xs" onClick={onAccept} data-testid="wakeful-rest-accept">
				Take {seconds}s rest
			</Button>
			<Button size="xs" variant="ghost" onClick={onSkip} data-testid="wakeful-rest-skip">
				Skip
			</Button>
		</div>
	);
}

export function WakefulRestOverlay({ seconds, onDone }: { seconds: number; onDone(restedSeconds: number, completed: boolean): void }) {
	const [left, setLeft] = useState(seconds);
	const startedAt = useRef(Date.now());
	const done = useRef(false);
	const finish = useRef(onDone);
	finish.current = onDone;

	useEffect(() => {
		const end = (completed: boolean) => {
			if (done.current) return;
			done.current = true;
			finish.current(Math.round((Date.now() - startedAt.current) / 1000), completed);
		};
		const tick = window.setInterval(() => {
			const remaining = Math.max(0, seconds - Math.floor((Date.now() - startedAt.current) / 1000));
			setLeft(remaining);
			if (remaining === 0) end(true);
		}, 250);
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				end(false);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.clearInterval(tick);
			window.removeEventListener("keydown", onKey);
		};
	}, [seconds]);

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Wakeful rest"
			data-testid="wakeful-rest-overlay"
			style={{ zIndex: INTERACTION_LAYER_Z_BASE + 40 }}
			className="lh-no-drag fixed inset-0 flex flex-col items-center justify-center gap-8 bg-background/97"
		>
			<div aria-hidden className="lh-wakeful-breath size-28 rounded-full border border-border bg-muted/40" />
			<p className="text-sm tabular-nums text-muted-foreground" aria-live="off">
				{left}s
			</p>
			<button
				type="button"
				onClick={() => {
					if (done.current) return;
					done.current = true;
					onDone(Math.round((Date.now() - startedAt.current) / 1000), false);
				}}
				className="text-xs text-muted-foreground/70 underline-offset-4 hover:text-muted-foreground hover:underline"
			>
				End early
			</button>
			<style>{`
				@keyframes lh-wakeful-breath { 0%, 100% { transform: scale(0.94); opacity: 0.55; } 50% { transform: scale(1.04); opacity: 0.8; } }
				.lh-wakeful-breath { animation: lh-wakeful-breath 8s ease-in-out infinite; }
				@media (prefers-reduced-motion: reduce) { .lh-wakeful-breath { animation: none; } }
			`}</style>
		</div>
	);
}
