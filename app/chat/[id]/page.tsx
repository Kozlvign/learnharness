import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { resolveSettings, slotsConfigured, type LhMessage } from "@/src/core";
import {
	compactionInFlight,
	getChat,
	isTurnRunning,
	readAnkiLedger,
	readGlossaryViewForChat,
	readSettingsRecord,
	sessionCost,
	sessionCoverage,
	sideChats,
	turnFailure,
} from "@/src/server";

export const dynamic = "force-dynamic";

/** Strip provider-only cryptographic thinking signatures from the RSC payload;
 *  the browser never reads them and they can add megabytes to long sessions. */
function slimMessagesForClient(messages: readonly LhMessage[]): LhMessage[] {
	let changed = false;
	const out = messages.map((m) => {
		if (m.role !== "assistant" || !Array.isArray(m.content)) return m;
		let contentChanged = false;
		const nextContent = m.content.map((block) => {
			if (block && typeof block === "object" && "thinkingSignature" in block) {
				contentChanged = true;
				const { thinkingSignature: _sig, ...rest } = block as unknown as Record<string, unknown>;
				return rest;
			}
			return block;
		});
		if (!contentChanged) return m;
		changed = true;
		return { ...m, content: nextContent } as LhMessage;
	});
	return changed ? out : (messages as LhMessage[]);
}

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChat(id);
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const kind = chat.kind ?? "teach";
	const resolvedGraph = resolveSettings(record ?? null).graph;
	const side = sideChats.list(chat.id);
	const initialAnkiCards = readAnkiLedger().cards.filter((card) => card.chatId === chat.id);
	return (
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={kind}
			// Wave D: the record IS native agent history — the client view is
			// derived app-side (core/view.ts projectView; GET serves the same
			// native messages).
			initialMessages={slimMessagesForClient(chat.messages)}
			initialAtlas={chat.atlas}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={isTurnRunning(chat.id)}
			initiallyCompacting={compactionInFlight(chat.id)}
			initialGlossary={readGlossaryViewForChat(chat.id)}
			initialAnkiCards={initialAnkiCards}
			initialSettings={chat.settings ?? null}
			initialModels={record?.models ?? null}
			initialTurns={chat.turns ?? []}
			initialPricing={sessionCost(chat)}
			initialCoverage={kind !== "practice" ? sessionCoverage(chat.id) : null}
			initialGraph={{ enabled: resolvedGraph.enabled, chunkTokens: resolvedGraph.extractionChunkTokens }}
			initialSideChats={side?.threads ?? []}
			initialSideChatsAnswering={Boolean(side && Object.keys(side.answering).length > 0)}
		/>
	);
}
