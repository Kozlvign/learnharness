"use client";
/**
 * /recall (fork, Wave 3 — Pillar 3.1): the blank-canvas recall studio as a
 * page of its own, the deep link the Graph and the Atlas open. The
 * Synthesis hub embeds the same studio in its recall tab.
 */
import { TopBar } from "@/components/top-bar";
import { RecallStudio, type RecallStudioProps } from "./recall-studio";

export function RecallScreen(props: RecallStudioProps) {
	return (
		<div className="flex h-dvh min-w-0 flex-col" data-testid="recall-screen">
			<TopBar>
				<h1 data-plugin-chrome-title className="min-w-0 truncate font-title text-3xl tracking-tight">
					Blank recall
				</h1>
				<div className="min-w-4 flex-1" aria-hidden="true" />
			</TopBar>
			<main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-5">
				<div className="mx-auto flex w-full max-w-6xl min-h-0 flex-1 flex-col">
					<RecallStudio {...props} />
				</div>
			</main>
		</div>
	);
}
