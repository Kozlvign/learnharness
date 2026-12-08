import { DEFAULT_GLOSSARY_SETTINGS } from "../../src/core/index.ts";

/** Fork: the background reads a mounted Chat makes on top of upstream's
 * (glossary, notebook, explainers, mastery, Anki, saved questions, coverage,
 * study stats, dictation and the session's model settings). Upstream fixtures
 * that mount the real Chat keep their strict URL allowlist and ask this first;
 * every answer is stable empty data, so these reads change nothing on screen. */
export function forkChatBackgroundResponse(url: string, chatId: string): Response | undefined {
	const id = encodeURIComponent(chatId);
	switch (url) {
		case `/api/chats/${id}?view=settings`: return Response.json({ settings: {} });
		case `/api/chats/${id}?view=stats`: return Response.json({ turns: [] });
		case `/api/chats/${id}?view=coverage`: return Response.json({ coverage: null });
		case `/api/explainers/${id}`: return Response.json({ state: { recasts: {}, ankiCards: {} } });
		case `/api/glossary?chatId=${id}`: return Response.json({ settings: DEFAULT_GLOSSARY_SETTINGS, entries: [], ankiEnabled: false });
		case `/api/mastery/overview?kind=plan&chatId=${id}`: return Response.json({ entities: [] });
		case `/api/notebook?scope=session&chatId=${id}&summary=1`: return Response.json({ hasContent: false });
		case "/api/notebook/prefs": return Response.json({ prefs: {} });
		case `/api/anki?chatId=${id}&ledgerOnly=1`: return Response.json({ cards: [] });
		case `/api/questions/capture?chatId=${id}`: return Response.json({ captured: {} });
		case "/api/dictation": return Response.json({ settings: { engine: "deepgram" }, model: { state: "missing" } });
		default: return undefined;
	}
}
