"use client";
/**
 * The blank-canvas recall canvas (fork, Wave 3 — Pillar 3.1), on
 * `@xyflow/react` and isolated from the knowledge graph's own canvas
 * (components/graph-canvas.ts). Pages that mount it import
 * `@xyflow/react/dist/style.css` (app/recall, app/synthesis).
 *
 * Editing: drag from a node's lower handle to another node to draw an arrow
 * (premise → conclusion). Joint premises go through an `∧` node: select two
 * or more ideas and "Group as joint premises", or add an `∧` and wire it.
 * Click an arrow or an `∧` to label the relation. Level 2 slots and level 3
 * generators are typed in place; a double click on the canvas adds a
 * generator at level 3.
 *
 * Review: the learner's layout with the three-color overlay (green exact,
 * amber inverted / split / partial, red dashed forgotten), read-only.
 */
import { createContext, memo, useCallback, useContext, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import {
	Background,
	BackgroundVariant,
	Controls,
	Handle,
	MarkerType,
	Panel,
	Position,
	ReactFlow,
	ReactFlowProvider,
	applyEdgeChanges,
	applyNodeChanges,
	useReactFlow,
	type Connection,
	type EdgeChange,
	type NodeChange,
	type NodeProps,
} from "@xyflow/react";
import { PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { RECALL_RELATIONS, type RecallLevel, type RecallRelationLabel } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	RECALL_RELATION_LABEL,
	canConnectRecall,
	groupAsJointPremises,
	isRecallRelation,
	newFreeNode,
	newJunctionNode,
	recallEdgeFor,
	relationOfEdge,
	setConceptLabel,
	setRecallRelation,
	type RecallConceptNode,
	type RecallFlow,
	type RecallFlowEdge,
	type RecallFlowNode,
	type RecallJunctionNode,
	type RecallTone,
} from "./canvas-model";

/** The overlay's inks (the approved plan's palette). */
export const RECALL_TONE_COLOR: Readonly<Record<RecallTone, string>> = {
	default: "#9ca3af",
	neutral: "#9ca3af",
	green: "#10b981",
	amber: "#f59e0b",
	red: "#ef4444",
};

interface CanvasActions {
	editable: boolean;
	onLabel(nodeId: string, label: string): void;
	onRemove(nodeId: string): void;
}

const CanvasActionsContext = createContext<CanvasActions>({ editable: false, onLabel: () => {}, onRemove: () => {} });

const HANDLE_CLASS = "!size-2.5 !border-2 !border-background !bg-muted-foreground";

const ConceptNodeView = memo(function ConceptNodeView({ id, data, selected }: NodeProps<RecallConceptNode>) {
	const actions = useContext(CanvasActionsContext);
	const typed = data.role === "slot" || data.role === "free";
	const editable = actions.editable && typed && !data.readOnly;
	return (
		<div
			data-testid={`recall-node-${data.role}`}
			className={cn(
				"group relative w-[200px] rounded-lg border bg-card px-3 py-2 text-xs shadow-sm",
				data.role === "anchor" && "border-2 border-foreground/70",
				data.role === "given" && "border-border",
				data.role === "slot" && "border-2 border-dashed border-primary/60",
				data.role === "free" && "border-primary/50",
				data.role === "ghost" && "border-2 border-dashed border-[#ef4444] bg-[#ef4444]/5 text-[#ef4444]",
				selected && "ring-2 ring-ring",
			)}
		>
			<Handle type="target" position={Position.Top} className={HANDLE_CLASS} isConnectable={actions.editable} />
			{data.role === "anchor" && <p className="mb-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">Anchor</p>}
			{data.role === "ghost" && <p className="mb-0.5 text-[10px] uppercase tracking-wide">Not on your canvas</p>}
			{editable ? (
				<textarea
					aria-label={data.role === "slot" ? "The bridging idea for this slot" : "This generator"}
					className="nodrag nowheel block w-full resize-none bg-transparent text-xs leading-snug outline-none placeholder:text-muted-foreground"
					rows={2}
					maxLength={200}
					placeholder={data.role === "slot" ? "??? — write the bridging lemma" : "An idea of this piece…"}
					value={data.label}
					onChange={(event) => actions.onLabel(id, event.target.value)}
				/>
			) : (
				<p className="leading-snug font-medium">{data.label || <span className="italic text-muted-foreground">(left blank)</span>}</p>
			)}
			{data.statement && !editable && <p className="mt-1 line-clamp-3 text-[11px] leading-snug text-muted-foreground">{data.statement}</p>}
			{data.revealed && (
				<p className={cn("mt-1.5 border-t border-border pt-1 text-[11px] leading-snug", data.match && data.match !== "none" ? "text-[#10b981]" : "text-muted-foreground")}>
					{data.match && data.match !== "none" ? "Matched: " : "It was: "}
					{data.revealed}
					{data.match === "semantic" && <span className="ml-1 text-muted-foreground">(model)</span>}
				</p>
			)}
			{data.readOnly && data.role === "free" && !data.revealed && <p className="mt-1.5 border-t border-border pt-1 text-[11px] text-muted-foreground">Not in the reference</p>}
			{data.feedback && <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{data.feedback}</p>}
			{actions.editable && data.role === "free" && (
				<button
					type="button"
					aria-label="Remove this generator"
					className="nodrag absolute -top-2 -right-2 hidden size-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground group-hover:flex hover:text-foreground"
					onClick={() => actions.onRemove(id)}
				>
					<XIcon className="size-3" />
				</button>
			)}
			<Handle type="source" position={Position.Bottom} className={HANDLE_CLASS} isConnectable={actions.editable} />
		</div>
	);
});

const JunctionNodeView = memo(function JunctionNodeView({ data, selected }: NodeProps<RecallJunctionNode>) {
	const actions = useContext(CanvasActionsContext);
	const tone = data.tone ?? "default";
	return (
		<div className="flex flex-col items-center" data-testid="recall-junction">
			<div
				title="Joint premises: everything pointing in works only together"
				className={cn("relative flex size-10 items-center justify-center rounded-full border-2 bg-card font-title text-lg", selected && "ring-2 ring-ring", tone === "red" && "border-dashed")}
				style={{ borderColor: tone === "default" ? undefined : RECALL_TONE_COLOR[tone], color: tone === "default" ? undefined : RECALL_TONE_COLOR[tone] }}
			>
				<Handle type="target" position={Position.Top} className={HANDLE_CLASS} isConnectable={actions.editable} />
				∧
				<Handle type="source" position={Position.Bottom} className={HANDLE_CLASS} isConnectable={actions.editable} />
			</div>
		</div>
	);
});

const NODE_TYPES = { concept: ConceptNodeView, joint: JunctionNodeView };

function displayEdges(flow: RecallFlow): RecallFlowEdge[] {
	return flow.edges.map((edge) => {
		const tone = edge.data?.tone ?? "default";
		const color = RECALL_TONE_COLOR[tone];
		const relation = edge.data?.role === "premise" ? null : relationOfEdge(flow, edge);
		const label = [relation ? RECALL_RELATION_LABEL[relation] : null, edge.data?.badge].filter(Boolean).join(" · ");
		const style: CSSProperties = {
			stroke: color,
			strokeWidth: tone === "default" ? 1.5 : 2.25,
			...(tone === "red" ? { strokeDasharray: "6 4" } : tone === "neutral" ? { strokeDasharray: "2 4" } : {}),
		};
		return {
			...edge,
			style,
			...(label ? { label, labelStyle: { fontSize: 10, fill: tone === "default" || tone === "neutral" ? "var(--muted-foreground)" : color } } : {}),
			...(edge.data?.role === "premise" ? {} : { markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 } }),
		};
	});
}

const FLOW_STYLE = {
	"--xy-background-color": "var(--background)",
	"--xy-background-pattern-color": "var(--border)",
	"--xy-edge-label-background-color": "var(--background)",
	"--xy-edge-label-color": "var(--muted-foreground)",
	"--xy-controls-button-background-color": "var(--card)",
	"--xy-controls-button-background-color-hover": "var(--accent)",
	"--xy-controls-button-color": "var(--foreground)",
	"--xy-controls-button-color-hover": "var(--foreground)",
	"--xy-controls-button-border-color": "var(--border)",
	"--xy-connectionline-stroke": "#9ca3af",
} as CSSProperties;

export interface RecallCanvasProps {
	flow: RecallFlow;
	/** Absent in review: the canvas is read-only. */
	onFlow?: (next: RecallFlow) => void;
	level: RecallLevel;
	className?: string;
}

function RecallCanvasInner({ flow, onFlow, level, className }: RecallCanvasProps) {
	const editable = Boolean(onFlow);
	const { screenToFlowPosition } = useReactFlow();
	const wrapperRef = useRef<HTMLDivElement>(null);
	const [selection, setSelection] = useState<{ nodes: string[]; edges: string[] }>({ nodes: [], edges: [] });

	const update = useCallback((next: RecallFlow) => onFlow?.(next), [onFlow]);

	const actions = useMemo<CanvasActions>(
		() => ({
			editable,
			onLabel: (nodeId, label) => update(setConceptLabel(flow, nodeId, label)),
			onRemove: (nodeId) => update({ nodes: flow.nodes.filter((node) => node.id !== nodeId), edges: flow.edges.filter((edge) => edge.source !== nodeId && edge.target !== nodeId) }),
		}),
		[editable, flow, update],
	);

	const onNodesChange = useCallback(
		(changes: NodeChange<RecallFlowNode>[]) => {
			if (!editable) return;
			const nodes = applyNodeChanges(changes, flow.nodes) as RecallFlowNode[];
			const ids = new Set(nodes.map((node) => node.id));
			update({ nodes, edges: flow.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) });
		},
		[editable, flow, update],
	);

	const onEdgesChange = useCallback(
		(changes: EdgeChange<RecallFlowEdge>[]) => {
			if (!editable) return;
			update({ nodes: flow.nodes, edges: applyEdgeChanges(changes, flow.edges) as RecallFlowEdge[] });
		},
		[editable, flow, update],
	);

	const onConnect = useCallback(
		(connection: Connection) => {
			if (!editable || !canConnectRecall(flow, connection.source, connection.target)) return;
			update({ nodes: flow.nodes, edges: [...flow.edges, recallEdgeFor(flow, connection.source, connection.target)] });
		},
		[editable, flow, update],
	);

	const isValidConnection = useCallback((connection: { source: string | null; target: string | null }) => canConnectRecall(flow, connection.source, connection.target), [flow]);

	const centerPosition = () => {
		const rect = wrapperRef.current?.getBoundingClientRect();
		return rect ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
	};

	const addGenerator = (position = centerPosition()) => {
		const node = newFreeNode(flow, { x: Math.round(position.x - 100), y: Math.round(position.y - 28) });
		update({ nodes: [...flow.nodes.map((candidate) => ({ ...candidate, selected: false })), { ...node, selected: true }], edges: flow.edges });
	};

	const addJunction = () => {
		const position = centerPosition();
		update({ nodes: [...flow.nodes, newJunctionNode(flow, { x: Math.round(position.x - 20), y: Math.round(position.y - 20) })], edges: flow.edges });
	};

	const onPaneClick = (event: ReactMouseEvent) => {
		if (!editable || level !== 3 || event.detail !== 2) return;
		addGenerator(screenToFlowPosition({ x: event.clientX, y: event.clientY }));
	};

	const selectedConcepts = selection.nodes.filter((id) => flow.nodes.find((node) => node.id === id)?.data.kind === "concept");
	const selectedEdge = selection.edges.length === 1 ? flow.edges.find((edge) => edge.id === selection.edges[0]) : undefined;
	const selectedJunction = selection.nodes.length === 1 && selection.edges.length === 0 ? flow.nodes.find((node): node is RecallJunctionNode => node.id === selection.nodes[0] && node.data.kind === "joint") : undefined;
	const relationTarget = selectedEdge ? { edgeId: selectedEdge.id } : selectedJunction ? { junctionId: selectedJunction.id } : null;
	const currentRelation: RecallRelationLabel | null = selectedEdge ? relationOfEdge(flow, selectedEdge) : selectedJunction ? selectedJunction.data.relation : null;

	const removeSelected = () => {
		const nodeIds = new Set(
			selection.nodes.filter((id) => {
				const node = flow.nodes.find((candidate) => candidate.id === id);
				return node && node.deletable !== false;
			}),
		);
		const edgeIds = new Set(selection.edges);
		update({
			nodes: flow.nodes.filter((node) => !nodeIds.has(node.id)),
			edges: flow.edges.filter((edge) => !edgeIds.has(edge.id) && !nodeIds.has(edge.source) && !nodeIds.has(edge.target)),
		});
	};

	const edges = useMemo(() => displayEdges(flow), [flow]);
	const removable = selection.edges.length > 0 || selection.nodes.some((id) => flow.nodes.find((node) => node.id === id)?.deletable !== false);

	return (
		<CanvasActionsContext.Provider value={actions}>
			<div ref={wrapperRef} data-testid="recall-canvas" className={cn("relative h-full min-h-[420px] w-full overflow-hidden rounded-lg border border-border", className)}>
				<ReactFlow<RecallFlowNode, RecallFlowEdge>
					nodes={flow.nodes}
					edges={edges}
					nodeTypes={NODE_TYPES}
					onNodesChange={onNodesChange}
					onEdgesChange={onEdgesChange}
					onConnect={onConnect}
					isValidConnection={isValidConnection}
					onSelectionChange={({ nodes, edges: selected }) => setSelection({ nodes: nodes.map((node) => node.id), edges: selected.map((edge) => edge.id) })}
					onPaneClick={onPaneClick}
					nodesDraggable={editable}
					nodesConnectable={editable}
					elementsSelectable={editable}
					deleteKeyCode={editable ? ["Backspace", "Delete"] : null}
					zoomOnDoubleClick={false}
					fitView
					fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
					minZoom={0.25}
					maxZoom={1.75}
					proOptions={{ hideAttribution: true }}
					style={FLOW_STYLE}
				>
					<Background variant={BackgroundVariant.Dots} gap={18} size={1} />
					<Controls showInteractive={false} position="bottom-right" />
					{editable && (
						<Panel position="top-left" className="flex flex-wrap items-center gap-1.5">
							{level === 3 && (
								<Button size="xs" variant="outline" className="bg-background" onClick={() => addGenerator()} data-testid="recall-add-generator">
									<PlusIcon className="size-3.5" /> Add generator
								</Button>
							)}
							<Button size="xs" variant="outline" className="bg-background" onClick={addJunction} title="An ∧ node: everything pointing into it works only together" data-testid="recall-add-junction">
								Add ∧
							</Button>
							{selectedConcepts.length >= 2 && (
								<Button size="xs" variant="outline" className="bg-background" onClick={() => update(groupAsJointPremises(flow, selectedConcepts))} data-testid="recall-group-joint">
									Group as joint premises
								</Button>
							)}
							{relationTarget && currentRelation && (
								<label className="flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs">
									<span className="text-muted-foreground">Relation</span>
									<select
										aria-label="Relation of the selected arrow"
										className="bg-transparent text-xs outline-none"
										value={currentRelation}
										onChange={(event) => {
											if (isRecallRelation(event.target.value)) update(setRecallRelation(flow, relationTarget, event.target.value));
										}}
									>
										{RECALL_RELATIONS.map((relation) => (
											<option key={relation} value={relation}>
												{RECALL_RELATION_LABEL[relation]}
											</option>
										))}
									</select>
								</label>
							)}
							{removable && (
								<Button size="xs" variant="ghost" className="bg-background" onClick={removeSelected} aria-label="Remove the selection">
									<Trash2Icon className="size-3.5" />
								</Button>
							)}
						</Panel>
					)}
				</ReactFlow>
			</div>
		</CanvasActionsContext.Provider>
	);
}

export function RecallCanvas(props: RecallCanvasProps) {
	return (
		<ReactFlowProvider>
			<RecallCanvasInner {...props} />
		</ReactFlowProvider>
	);
}
