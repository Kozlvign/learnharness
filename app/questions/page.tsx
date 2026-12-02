import { QuestionsScreen } from "@/components/questions/questions-screen";

// Fork: question bank (docs/questions-and-mastery.md). `?run=<id>` opens a
// run; `?q=<questionId>` opens it at that question; `?topic=`, `?link=`, and
// `?generate=` deep-link from Mastery / Atlas / Graph.
export const dynamic = "force-dynamic";

export default async function QuestionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const params = await searchParams;
	const run = typeof params.run === "string" && params.run ? params.run : null;
	const at = typeof params.q === "string" && params.q ? params.q : null;
	const topic = typeof params.topic === "string" && params.topic ? params.topic : null;
	const link = typeof params.link === "string" && params.link ? params.link : null;
	const generate = typeof params.generate === "string" && params.generate ? params.generate : null;
	const generateTitle = typeof params.generateTitle === "string" && params.generateTitle ? params.generateTitle : null;
	return (
		<QuestionsScreen
			runId={run}
			startAt={at}
			initialTopicId={topic}
			initialLink={link}
			initialGenerateKey={generate}
			initialGenerateTitle={generateTitle}
		/>
	);
}
