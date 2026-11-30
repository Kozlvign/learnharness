"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 * SelectionToolbar action: select any word/phrase (including KaTeX math) in a
 * tutor message and click "Add to glossary" to define and save it in context.
 */
import { BookMarkedIcon } from "lucide-react";
import { GLOSSARY_SELECTION_MAX } from "@/src/core";
import type { SelectionAction } from "@/components/selection-toolbar";

export interface GlossarySelectionRequest {
	selection: string;
	passage: string;
	sourceMessageId: string;
}

export function createGlossarySelectionAction({
	enabled,
	onDefine,
}: {
	enabled: boolean;
	onDefine: (request: GlossarySelectionRequest) => void;
}): SelectionAction {
	return {
		id: "glossary-add",
		label: "Add to glossary",
		ariaLabel: "Define selection and add it to the glossary",
		icon: BookMarkedIcon,
		visible: () => enabled,
		disabledLabel: (capture) =>
			capture.selector.text.trim().length > GLOSSARY_SELECTION_MAX ? "Shorten selection" : null,
		onSelect: (capture) => {
			const selection = capture.selector.text.trim();
			if (!selection) return false;
			const passage = `${capture.selector.prefix}${capture.selector.text}${capture.selector.suffix}`.trim();
			onDefine({
				selection,
				passage: passage || selection,
				sourceMessageId: capture.messageId,
			});
			return true;
		},
	};
}
