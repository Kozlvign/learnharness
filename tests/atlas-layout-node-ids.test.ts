/**
 * Fork parity with plan-layout-node-ids.test.ts (#845): the Course Atlas
 * macro view lays its plans out with the same dagre, which keys plain
 * objects by node id. A plan id naming an Object.prototype member used to
 * resolve to the prototype value (crashing layout), and "__proto__"
 * replaced the map's prototype instead of adding a node.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { AtlasEdge, AtlasPlan } from "../src/core/index.ts";
import { computeMacroLayout } from "../components/atlas-view.tsx";

const RESERVED_IDS = ["constructor", "toString", "__proto__"];

const plan = (id: string): AtlasPlan => ({
	id,
	title: `Plan ${id}`,
	kind: "spine",
	depth: "standard",
	status: "seed",
	goal: `Goal ${id}`,
	createdAt: "2026-12-08T00:00:00.000Z",
	updatedAt: "2026-12-08T00:00:00.000Z",
});

test("atlas plan ids that collide with Object.prototype keys lay out", () => {
	const plans = RESERVED_IDS.map(plan);
	const edges: AtlasEdge[] = RESERVED_IDS.slice(0, -1).map((id, index) => ({ from: id, to: RESERVED_IDS[index + 1]!, relation: "requires" }));
	const layout = computeMacroLayout(plans, edges);

	assert.deepEqual([...layout.nodes.keys()].sort(), [...RESERVED_IDS].sort());
	for (const id of RESERVED_IDS) {
		const node = layout.nodes.get(id)!;
		assert.equal(node.id, id);
		assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), `position for ${id}`);
		assert.ok(node.w > 0 && node.h > 0, `size for ${id}`);
	}
	assert.deepEqual(layout.edges.map((edge) => `${edge.from}->${edge.to}`), edges.map((edge) => `${edge.from}->${edge.to}`));
	for (const edge of layout.edges) assert.ok(edge.d.length > 0, `path for ${edge.from}->${edge.to}`);
	assert.ok(layout.width > 0 && layout.height > 0);
});

test("ordinary atlas ids keep their left-to-right geometry", () => {
	const layout = computeMacroLayout([plan("a"), plan("b")], [{ from: "a", to: "b", relation: "requires" }]);
	assert.ok(layout.nodes.get("b")!.x > layout.nodes.get("a")!.x);
});
