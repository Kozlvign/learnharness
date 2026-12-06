/**
 * The pedagogical supervisor (fork, docs/rigor.md, "The supervisor"): the
 * pure read of the current class (C3, E7, E1, E3, delivery, the learner's
 * explicit wishes), the guard's one block per rule per turn, the
 * `<pedagogical_supervisor>` note, the server read, and the setting.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { CHECK_VERDICT_TOOL } from "../src/core/mastery/contract.ts";
import {
	learnerBypassOf,
	superviseClass,
	supervisorNodeMasteryOf,
	type PedagogicalSupervisorReport,
	type SupervisorNodeMastery,
} from "../src/core/pedagogical-supervisor.ts";
import { makePedagogicalGuard, pedagogicalSupervisorNote } from "../src/agent/pedagogical-guard.ts";
import { teacherTutorState } from "../src/agent/teacher-agent.ts";
import { superviseTeachingTurn } from "../src/server/pedagogical-supervisor.ts";
import { parseAgentSettingsBody } from "../src/server/settings-body.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { composePedagogicalSupervisor } from "../components/settings/agent-section.tsx";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
let seq = 0;

function assistant(at: number, calls: Array<{ id: string; name: string; args: Record<string, unknown> }>, text = ""): LhMessage {
	return {
		id: `a_${++seq}`,
		role: "assistant",
		content: [
			...(text ? [{ type: "text" as const, text }] : []),
			...calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.args })),
		],
		api: "faux",
		provider: "faux",
		model: "faux-model",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: calls.length ? "toolUse" : "stop",
		timestamp: at,
	} as unknown as LhMessage;
}

function result(callId: string, tool: string, at: number, details: Record<string, unknown>, isError = false): LhMessage {
	return {
		id: `r_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName: tool,
		content: [{ type: "text", text: "ok" }],
		details,
		isError,
		timestamp: at,
	} as unknown as LhMessage;
}

function user(at: number, text: string): LhMessage {
	return { id: `u_${++seq}`, role: "user", content: text, timestamp: at } as unknown as LhMessage;
}

function marker(customType: string, at: number, details: Record<string, unknown> = {}): LhMessage {
	return { id: `m_${++seq}`, role: "custom", customType, content: "", display: true, details, timestamp: at } as unknown as LhMessage;
}

function handoff(at: number): LhMessage[] {
	return [
		assistant(at, [{ id: "pd_1", name: "probe_done", args: { summary: "ready" } }]),
		result("pd_1", "probe_done", at + 1, { ok: true }),
		marker("probe-handoff", at + 2),
	];
}

/** A posed and answered multiple-choice teach check. */
function quizTurn(at: number, id: string, args: Record<string, unknown>, answer: Record<string, unknown> | null, text = ""): LhMessage[] {
	const call = assistant(at, [{ id, name: "quiz", args: { type: "check", question: "q", ...args } }], text);
	return answer ? [call, result(id, "quiz", at + 1, { kind: "quiz", dontKnow: false, answers: [], answeredAt: new Date(at + 1).toISOString(), ...answer })] : [call];
}

const mastery = (patch: Partial<SupervisorNodeMastery> = {}): SupervisorNodeMastery => ({
	regressed: false,
	openGaps: [],
	overconfident: false,
	readyToMaster: false,
	due: false,
	leech: false,
	challengePassed: false,
	...patch,
});

/** A course: the first class taught n1 and n2, then a new class after 14 h. */
function resumedCourse(): LhMessage[] {
	return [
		...handoff(T0),
		...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "step", rung: 2 }, { correct: true, confidence: 60 }),
		...quizTurn(T0 + 20, "q2", { nodeId: "n2", intent: "step", rung: 2 }, { correct: true, confidence: 60 }),
		marker("session-resume", T0 + 14 * HOUR, { gapMs: 14 * HOUR, lastActivityAt: T0 + 21 }),
		user(T0 + 14 * HOUR + 1, "Oi, voltei!"),
	];
}

describe("the class the supervisor reads", () => {
	it("before teaching, everything is off", () => {
		const report = superviseClass({ messages: [user(T0, "hello")] });
		assert.equal(report.classStart, -1);
		assert.equal(report.c3ReviewGate.active, false);
		assert.equal(report.e7ExitGate.active, false);
		assert.equal(report.e1Calibration.signal, "ok");
		assert.deepEqual(report.deliveryDrift, []);
	});

	it("a record without the handoff wake starts at its probe_done result", () => {
		const messages = [...handoff(T0).slice(0, 2), ...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "step", rung: 2 }, null)];
		assert.equal(superviseClass({ messages }).classStart, 1);
	});
});

describe("C3: a new class opens with review", () => {
	it("aims the reviews at what the ledger flags, in order, then at the nodes taught last", () => {
		const messages = resumedCourse();
		const flagged = new Map([
			["n9", mastery({ due: true, title: "Due node" })],
			["n7", mastery({ openGaps: ["sign-error"] })],
			["n8", mastery({ regressed: true })],
		]);
		const report = superviseClass({ messages, mastery: flagged, nodeTitles: new Map([["n7", "Gap node"]]) });
		assert.equal(report.c3ReviewGate.active, true);
		assert.equal(report.c3ReviewGate.resumed, true);
		assert.equal(report.c3ReviewGate.gapMs, 14 * HOUR);
		assert.deepEqual(
			report.c3ReviewGate.targets.map((t) => [t.nodeId, t.reason]),
			[["n8", "slipped"], ["n7", "open-gap"], ["n9", "due"]],
		);
		assert.equal(report.c3ReviewGate.targets[1]!.gap, "sign-error");
		assert.equal(report.c3ReviewGate.targets[1]!.title, "Gap node");
		// Nothing flagged: the nodes taught last, newest first.
		const plain = superviseClass({ messages });
		assert.deepEqual(plain.c3ReviewGate.targets.map((t) => [t.nodeId, t.reason]), [["n2", "recent"], ["n1", "recent"]]);
	});

	it("turns off after two reviews, and without a resume marker", () => {
		const messages = [
			...resumedCourse(),
			...quizTurn(T0 + 15 * HOUR, "r1", { nodeId: "n1", intent: "review", rung: 2 }, { correct: true }),
		];
		const one = superviseClass({ messages });
		assert.equal(one.c3ReviewGate.active, true);
		assert.equal(one.c3ReviewGate.reviewsPosed, 1);
		assert.deepEqual(one.c3ReviewGate.targets.map((t) => t.nodeId), ["n2"], "a node reviewed this class is not named again");
		messages.push(...quizTurn(T0 + 15 * HOUR + 10, "r2", { nodeId: "n2", intent: "review", rung: 2 }, { correct: true }));
		assert.equal(superviseClass({ messages }).c3ReviewGate.active, false);
		assert.equal(superviseClass({ messages: resumedCourse().filter((m) => !(m.role === "custom" && m.customType === "session-resume")) }).c3ReviewGate.active, false);
	});

	it("respects the learner's wish to skip the review, in Portuguese or English", () => {
		for (const text of ["Podemos pular a revisão hoje?", "vamos sem revisao", "Não quero fazer revisão agora", "skip the review please", "No review today"]) {
			const messages = [...resumedCourse().slice(0, -1), user(T0 + 14 * HOUR + 1, text)];
			const report = superviseClass({ messages });
			assert.equal(report.learnerRequestedBypass.review, true, text);
			assert.equal(report.c3ReviewGate.active, false, text);
		}
		assert.equal(learnerBypassOf([user(T0, "Revisei tudo ontem, pode começar")]).review, false);
	});
});

describe("E7: a node leaves with its challenge", () => {
	const taught = (): LhMessage[] => [
		...handoff(T0),
		...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "step", rung: 2 }, { correct: true }),
		...quizTurn(T0 + 20, "q2", { nodeId: "n1", intent: "climb", rung: 3 }, { correct: true }),
	];

	it("is active on the node taught with step or climb checks until its challenge", () => {
		const report = superviseClass({ messages: taught(), nodeTitles: new Map([["n1", "Limits"]]) });
		assert.deepEqual(report.e7ExitGate, { active: true, nodeId: "n1", title: "Limits" });
		const challenged = [...taught(), ...quizTurn(T0 + 30, "c1", { nodeId: "n1", intent: "challenge", rung: 5 }, { correct: false })];
		assert.equal(superviseClass({ messages: challenged }).e7ExitGate.active, false);
		assert.equal(superviseClass({ messages: taught(), mastery: new Map([["n1", mastery({ challengePassed: true })]]) }).e7ExitGate.active, false);
	});

	it("exempts exploratory and fast plans, and a learner who asks to move on", () => {
		assert.equal(superviseClass({ messages: taught(), depthOf: () => "exploratory" }).e7ExitGate.active, false);
		assert.equal(superviseClass({ messages: taught(), depthOf: () => "fast" }).e7ExitGate.active, false);
		assert.equal(superviseClass({ messages: taught(), depthOf: () => "rigorous" }).e7ExitGate.active, true);
		for (const text of ["Podemos ir para o próximo tópico?", "vamos mudar de assunto", "let's move on", "next topic please"]) {
			const report = superviseClass({ messages: [...taught(), user(T0 + 40, text)] });
			assert.equal(report.learnerRequestedBypass.node, true, text);
			assert.equal(report.e7ExitGate.active, false, text);
		}
		const focus = superviseClass({ messages: [...taught(), marker("atlas-focus", T0 + 40)] });
		assert.equal(focus.e7ExitGate.active, false, "an Atlas focus change is the learner's choice");
	});
});

describe("E1 and E3: questions at the learner's edge", () => {
	it("reads too easy, too hard, and leaves out predictions and careless slips", () => {
		const run = (outcomes: Array<boolean | "careless" | "predict">, rung = 3) => {
			const messages: LhMessage[] = [...handoff(T0)];
			outcomes.forEach((outcome, i) => {
				if (outcome === "careless") {
					messages.push(assistant(T0 + 10 + i * 10, [{ id: `e${i}`, name: "explain", args: { type: "check", nodeId: `n${i}`, intent: "step", rung, question: "q" } }]));
					messages.push(result(`e${i}`, "explain", T0 + 11 + i * 10, { kind: "explain", text: "x", dontKnow: false, answers: [] }));
					messages.push(result(`v${i}`, CHECK_VERDICT_TOOL, T0 + 12 + i * 10, { ok: true, toolCallId: `e${i}`, verdict: "incorrect", missClass: "careless" }));
				} else if (outcome === "predict") {
					messages.push(...quizTurn(T0 + 10 + i * 10, `p${i}`, { type: "predict", nodeId: `n${i}`, intent: "step" }, { correct: false }));
				} else {
					messages.push(...quizTurn(T0 + 10 + i * 10, `q${i}`, { nodeId: `n${i}`, intent: "step", rung }, { correct: outcome, confidence: 50 }));
				}
			});
			return superviseClass({ messages }).e1Calibration;
		};
		assert.deepEqual(run([true, true, true, true, true]), { signal: "too-easy", graded: 5, correct: 5 });
		assert.deepEqual(run([true, false, false, false]), { signal: "too-hard", graded: 4, correct: 1 });
		assert.deepEqual(run([true, true, true, false]), { signal: "ok", graded: 4, correct: 3 });
		assert.deepEqual(run([true, "careless", "predict", true, true, false]), { signal: "ok", graded: 4, correct: 3 }, "slips and predictions are left out");
	});

	it("three confident successes in a row at one low rung read as too easy", () => {
		const messages = [
			...handoff(T0),
			...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "step", rung: 2 }, { correct: true, confidence: 90 }),
			...quizTurn(T0 + 20, "q2", { nodeId: "n2", intent: "step", rung: 2 }, { correct: true, confidence: 80 }),
			...quizTurn(T0 + 30, "q3", { nodeId: "n3", intent: "step", rung: 2 }, { correct: true, confidence: 70 }),
		];
		assert.equal(superviseClass({ messages }).e1Calibration.signal, "too-easy");
	});

	it("E3: a confident success on the current node calls for a climb", () => {
		const base = [...handoff(T0), ...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "step", rung: 3 }, { correct: true, confidence: 90 })];
		assert.deepEqual(superviseClass({ messages: base, nodeTitles: new Map([["n1", "Limits"]]) }).e3NoClimbAlert, { nodeId: "n1", rung: 3, title: "Limits" });
		const unsure = [...handoff(T0), ...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "step", rung: 3 }, { correct: true, confidence: 60 })];
		assert.equal(superviseClass({ messages: unsure }).e3NoClimbAlert, null);
		const top = [...handoff(T0), ...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "challenge", rung: 6 }, { correct: true, confidence: 95 })];
		assert.equal(superviseClass({ messages: top }).e3NoClimbAlert, null);
	});
});

describe("delivery: what the last teaching turn missed", () => {
	const turn = (text: string, args: Record<string, unknown> = { nodeId: "n1", intent: "step", rung: 2 }, extra: LhMessage[] = []) => [
		...handoff(T0),
		user(T0 + 5, "começar"),
		...extra,
		...quizTurn(T0 + 10, "q1", args, { correct: true }, text),
	];

	it("P1: a new step without its callout", () => {
		assert.deepEqual(superviseClass({ messages: turn("The derivative is a slope.") }).deliveryDrift, ["P1"]);
		assert.deepEqual(superviseClass({ messages: turn("> [!IMPORTANT]\n> The derivative is a slope.") }).deliveryDrift, []);
		assert.deepEqual(superviseClass({ messages: turn("Recall the slope.", { nodeId: "n1", intent: "review", rung: 2 }) }).deliveryDrift, [], "a review carries no new core");
	});

	it("P2, P3 and V1", () => {
		const solution = "> [!IMPORTANT]\n> Solve it.\n\n1. $x+1=3$\n2. $x=3-1$\n3. $x=2$";
		assert.deepEqual(superviseClass({ messages: turn(solution) }).deliveryDrift, ["P2"]);
		const wall = `> [!IMPORTANT]\n> Core.\n\n${"word ".repeat(400)}`;
		assert.deepEqual(superviseClass({ messages: turn(wall) }).deliveryDrift, ["P3"]);
		const diagram = "```mermaid\ngraph TD\nA-->B\n```";
		assert.deepEqual(superviseClass({ messages: turn(diagram, { nodeId: "n1", intent: "climb", rung: 3 }) }).deliveryDrift, ["V1"]);
	});

	it("reads only the turn before the learner's latest input", () => {
		const messages = [...turn("The derivative is a slope."), user(T0 + 50, "ok"), assistant(T0 + 60, [], "> [!IMPORTANT]\n> Fine."), user(T0 + 70, "next")];
		assert.deepEqual(superviseClass({ messages }).deliveryDrift, []);
	});
});

describe("the guard: one block per rule per turn", () => {
	const call = (id: string, args: Record<string, unknown>, name = "quiz") => {
		const message = assistant(T0, [{ id, name, args }]) as Extract<LhMessage, { role: "assistant" }>;
		return { assistantMessage: message as never, toolCall: message.content[0] as never, args };
	};

	it("C3: blocks a non-review question once, then lets the retry through", async () => {
		const report = superviseClass({ messages: resumedCourse(), mastery: new Map([["n1", mastery({ regressed: true, title: "Limits" })]]) });
		const guard = makePedagogicalGuard(report);
		const blocked = await guard.beforeToolCall(call("x1", { type: "check", nodeId: "n3", intent: "step", rung: 2 }));
		assert.equal(blocked?.block, true);
		assert.match(blocked!.reason!, /Rule C3/);
		assert.match(blocked!.reason!, /"Limits" \(nodeId n1\)/);
		assert.equal(await guard.beforeToolCall(call("x2", { type: "check", nodeId: "n3", intent: "step", rung: 2 })), undefined, "never twice");
		const fresh = makePedagogicalGuard(report);
		assert.equal(await fresh.beforeToolCall(call("x3", { type: "check", nodeId: "n1", intent: "review", rung: 2 })), undefined, "a review passes");
		assert.equal(await fresh.beforeToolCall(call("x4", { pdf: "a.pdf" }, "read_pdf")), undefined, "other tools pass");
	});

	it("C3: a review in the same batch opens the class", async () => {
		const guard = makePedagogicalGuard(superviseClass({ messages: resumedCourse() }));
		const message = assistant(T0, [
			{ id: "b1", name: "quiz", args: { type: "check", nodeId: "n1", intent: "review", rung: 2 } },
			{ id: "b2", name: "explain", args: { type: "check", nodeId: "n3", intent: "step", rung: 2 } },
		]) as Extract<LhMessage, { role: "assistant" }>;
		const second = await guard.beforeToolCall({ assistantMessage: message as never, toolCall: message.content[1] as never, args: { type: "check", nodeId: "n3", intent: "step", rung: 2 } });
		assert.equal(second, undefined);
	});

	it("E7: blocks moving forward to another node once, asking for the challenge", async () => {
		const messages = [
			...handoff(T0),
			...quizTurn(T0 + 10, "q1", { nodeId: "n1", intent: "step", rung: 2 }, { correct: true }),
		];
		const guard = makePedagogicalGuard(superviseClass({ messages }));
		assert.equal(await guard.beforeToolCall(call("s1", { type: "check", nodeId: "n1", intent: "climb", rung: 3 })), undefined, "the same node passes");
		assert.equal(await guard.beforeToolCall(call("s2", { type: "check", nodeId: "n0", intent: "review", rung: 2 })), undefined, "a review elsewhere passes");
		const blocked = await guard.beforeToolCall(call("s3", { type: "check", nodeId: "n2", intent: "step", rung: 2 }));
		assert.equal(blocked?.block, true);
		assert.match(blocked!.reason!, /Rule E7/);
		assert.match(blocked!.reason!, /intent "challenge", type "check", rung 4–6, nodeId "n1"/);
		assert.equal(await guard.beforeToolCall(call("s4", { type: "check", nodeId: "n2", intent: "step", rung: 2 })), undefined, "never twice");
	});

	it("the learner's wish turns both gates off", async () => {
		const messages = [...resumedCourse().slice(0, -1), user(T0 + 14 * HOUR + 1, "vamos pular a revisão e seguir em frente")];
		const guard = makePedagogicalGuard(superviseClass({ messages }));
		assert.equal(await guard.beforeToolCall(call("w1", { type: "check", nodeId: "n3", intent: "step", rung: 2 })), undefined);
	});
});

describe("the <pedagogical_supervisor> note", () => {
	it("is absent when the class needs nothing, and says only what is wrong", () => {
		const quiet = superviseClass({ messages: [...handoff(T0), user(T0 + 5, "oi")] });
		assert.equal(pedagogicalSupervisorNote(quiet), undefined);
		const loud: PedagogicalSupervisorReport = {
			...quiet,
			c3ReviewGate: { active: true, resumed: true, gapMs: 14 * HOUR, reviewsPosed: 0, targets: [{ nodeId: "n1", title: "Limits", reason: "open-gap", gap: "sign-error" }] },
			e7ExitGate: { active: true, nodeId: "n1" },
			e1Calibration: { signal: "too-easy", graded: 6, correct: 6 },
			e3NoClimbAlert: { nodeId: "n1", rung: 3 },
			deliveryDrift: ["P1", "V1"],
		};
		const note = pedagogicalSupervisorNote(loud)!;
		assert.match(note, /^<pedagogical_supervisor>\n/);
		assert.match(note, /<\/pedagogical_supervisor>$/);
		assert.match(note, /- C3: this class opened after 14 h away and still needs 2 review checks/);
		assert.match(note, /"Limits" \(nodeId n1\): open gap \(sign-error\)/);
		assert.match(note, /- E1: 6 of the class's last 6 graded checks/);
		assert.match(note, /- E3: .*rung 3\. The next check on it is rung 4 or above/);
		assert.match(note, /- Delivery: .*P1: .*; V1: /);
		assert.doesNotMatch(note, /E7/, "the exit gate is the guard's, not the note's");
	});

	it("rides the teacher's tutor state after the mastery note", () => {
		assert.equal(teacherTutorState(undefined, "<learner_mastery/>", "<pedagogical_supervisor/>"), "<learner_mastery/>\n\n<pedagogical_supervisor/>");
		assert.equal(teacherTutorState(undefined, undefined, undefined), undefined);
	});
});

describe("the server read", () => {
	it("maps the ledger's views and the plan's titles", () => {
		const view = {
			title: "Limits",
			nodeId: "n1",
			regressedAt: "2026-11-30T00:00:00.000Z",
			stage: "familiar",
			peakStage: "proficient",
			openGaps: ["sign-error"],
			overconfidentMissAt: null,
			nextGate: { readyToMaster: false },
			freshness: { state: "due" },
			leechCount: 2,
			challengePassed: false,
		} as never;
		assert.deepEqual(supervisorNodeMasteryOf(view), {
			title: "Limits",
			regressed: true,
			openGaps: ["sign-error"],
			overconfident: false,
			readyToMaster: false,
			due: true,
			leech: true,
			challengePassed: false,
		});
		const report = superviseTeachingTurn(
			{ id: "c1", tree: { nodes: [{ id: "n2", title: "Derivatives" }], edges: [], version: 1 } },
			resumedCourse(),
			() => new Map([["n1", view]]),
		)!;
		assert.deepEqual(report.c3ReviewGate.targets.map((t) => [t.nodeId, t.reason, t.title]), [["n1", "slipped", "Limits"], ["n2", "recent", "Derivatives"]]);
	});

	it("a failing read leaves the turn without the supervisor", () => {
		const original = console.error;
		console.error = () => {};
		try {
			assert.equal(superviseTeachingTurn({ id: "c1" }, resumedCourse(), () => { throw new Error("disk"); }), undefined);
		} finally {
			console.error = original;
		}
	});
});

describe("the setting: agent.pedagogicalSupervisor, ON when absent", () => {
	it("resolves, sanitizes, parses and composes", () => {
		assert.equal(resolveSettings(null).agent.pedagogicalSupervisor, true);
		assert.equal(resolveSettings({ version: 1, agent: { pedagogicalSupervisor: false } } as never).agent.pedagogicalSupervisor, false);
		assert.equal(sanitizeUserSettings({ version: 1, agent: { pedagogicalSupervisor: false } })?.agent?.pedagogicalSupervisor, false);
		assert.equal(sanitizeUserSettings({ version: 1, agent: { pedagogicalSupervisor: "off" } })?.agent?.pedagogicalSupervisor, undefined);
		const off = parseAgentSettingsBody({ pedagogicalSupervisor: false });
		assert.ok(off.ok);
		assert.equal(off.settings.pedagogicalSupervisor, false);
		assert.equal(parseAgentSettingsBody({ pedagogicalSupervisor: "no" }).ok, false);
		assert.deepEqual(composePedagogicalSupervisor({ graphTools: {} }, false), { graphTools: {}, pedagogicalSupervisor: false });
	});
});
