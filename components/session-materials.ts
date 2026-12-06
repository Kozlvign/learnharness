/**
 * Fork: side panel (docs/side-panel.md). The session's materials list moved
 * to src/core/session-materials.ts so the server can read it too (study
 * sheets, docs/study-sheets.md); this module keeps the components' import.
 */
export {
	diagramMaterialId,
	explainerMaterialId,
	findMaterial,
	learnerImageAnchorIds,
	learnerImageMaterialId,
	materialFallbackLabel,
	materialKindLabel,
	mermaidFences,
	mermaidTitle,
	PLAN_MATERIAL_ID,
	sessionMaterials,
	showImageMaterialId,
	steerMaterialId,
	svgTitle,
	switchesOnArrival,
	textPartKey,
	workedExampleMaterialId,
	type LearnerImage,
	type MaterialKind,
	type MaterialTarget,
	type SessionMaterial,
} from "@/src/core";
