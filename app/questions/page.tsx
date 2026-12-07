import { QuestionsScreen } from "@/components/questions/questions-screen";
import { QUESTION_KINDS, QUESTION_RUNG_MAX, QUESTION_RUNG_MIN, type BankQuestionKind } from "@/src/core";

// Fork: question bank (docs/questions-and-mastery.md). `?run=<id>` opens a
// run; `?q=<questionId>` opens it at that question; `?topic=`, `?link=`, and
// `?generate=` deep-link from Mastery / Atlas / Graph (`generateRung` and
// `generateKind`: what the topic's next gate needs).
export const dynamic = "force-dynamic";

export default async function QuestionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const params = await searchParams;
	const run = typeof params.run === "string" && params.run ? params.run : null;
	const at = typeof params.q === "string" && params.q ? params.q : null;
	const topic = typeof params.topic === "string" && params.topic ? params.topic : null;
	const link = typeof params.link === "string" && params.link ? params.link : null;
	const generate = typeof params.generate === "string" && params.generate ? params.generate : null;
	const generateTitle = typeof params.generateTitle === "string" && params.generateTitle ? params.generateTitle : null;
	const rung = typeof params.generateRung === "string" ? Number(params.generateRung) : NaN;
	const generateRung = Number.isInteger(rung) && rung >= QUESTION_RUNG_MIN && rung <= QUESTION_RUNG_MAX ? rung : null;
	const kind = typeof params.generateKind === "string" ? params.generateKind : "";
	const generateKind = (QUESTION_KINDS as readonly string[]).includes(kind) ? (kind as BankQuestionKind) : null;
	// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): `?forge=<mastery key>` opens the problem-posing lab.
	const forge = typeof params.forge === "string" && params.forge ? params.forge : null;
	return (
		<QuestionsScreen
			runId={run}
			startAt={at}
			initialTopicId={topic}
			initialLink={link}
			initialGenerateKey={generate}
			initialGenerateTitle={generateTitle}
			initialGenerateRung={generateRung}
			initialGenerateKind={generateKind}
			initialForgeKey={forge}
		/>
	);
}
