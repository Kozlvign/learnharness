"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 * Compact create/edit form used inside the inline card, the Side Panel
 * Glossary tab, and the Home Global Glossary panel.
 */
import { useState, type FormEvent } from "react";
import type { GlossaryResolvedEntry, GlossaryToolInput } from "@/src/core";
import { Button } from "@/components/ui/button";

export interface GlossaryEntryFormProps {
	initial?: Partial<GlossaryResolvedEntry>;
	submitLabel?: string;
	onSubmit: (input: GlossaryToolInput) => Promise<void>;
	onCancel: () => void;
}

export function GlossaryEntryForm({
	initial,
	submitLabel = "Save",
	onSubmit,
	onCancel,
}: GlossaryEntryFormProps) {
	const [term, setTerm] = useState(initial?.term ?? "");
	const [aliasesText, setAliasesText] = useState((initial?.aliases ?? []).join(", "));
	const [intuition, setIntuition] = useState(initial?.intuition ?? "");
	const [definition, setDefinition] = useState(initial?.definition ?? "");
	const [example, setExample] = useState(initial?.example ?? "");
	const [domain, setDomain] = useState(initial?.domain ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const handleSubmit = async (e: FormEvent) => {
		e.preventDefault();
		if (saving) return;
		const cleanTerm = term.trim();
		const cleanIntuition = intuition.trim();
		const cleanDefinition = definition.trim();
		if (!cleanTerm || !cleanIntuition || !cleanDefinition) {
			setError("Fill in the term, intuition and definition.");
			return;
		}
		const aliases = aliasesText
			.split(/[,\n]/)
			.map((part) => part.trim())
			.filter(Boolean);
		setSaving(true);
		setError(null);
		try {
			await onSubmit({
				term: cleanTerm,
				aliases,
				intuition: cleanIntuition,
				definition: cleanDefinition,
				...(example.trim() ? { example: example.trim() } : {}),
				...(domain.trim() ? { domain: domain.trim() } : {}),
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the glossary term.");
			setSaving(false);
		}
	};

	const fieldClass =
		"w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground";

	return (
		<form onSubmit={handleSubmit} className="flex flex-col gap-2.5 text-xs" data-testid="glossary-entry-form">
			<label className="flex flex-col gap-1">
				<span className="font-medium text-muted-foreground">Term</span>
				<input
					type="text"
					value={term}
					onChange={(e) => setTerm(e.target.value)}
					placeholder="e.g. Fechamento de $\mathbb{Q}$"
					className={fieldClass}
					autoFocus
					required
				/>
			</label>
			<div className="grid grid-cols-2 gap-2">
				<label className="flex flex-col gap-1">
					<span className="font-medium text-muted-foreground">Aliases</span>
					<input
						type="text"
						value={aliasesText}
						onChange={(e) => setAliasesText(e.target.value)}
						placeholder="Comma-separated forms"
						className={fieldClass}
					/>
				</label>
				<label className="flex flex-col gap-1">
					<span className="font-medium text-muted-foreground">Subject</span>
					<input
						type="text"
						value={domain}
						onChange={(e) => setDomain(e.target.value)}
						placeholder="Optional"
						className={fieldClass}
					/>
				</label>
			</div>
			<label className="flex flex-col gap-1">
				<span className="font-medium text-muted-foreground">Intuition</span>
				<input
					type="text"
					value={intuition}
					onChange={(e) => setIntuition(e.target.value)}
					placeholder="The idea in one plain sentence"
					className={fieldClass}
					required
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="font-medium text-muted-foreground">Definition</span>
				<textarea
					rows={3}
					value={definition}
					onChange={(e) => setDefinition(e.target.value)}
					placeholder="Precise definition (Markdown and $…$ math supported)"
					className={fieldClass}
					required
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="font-medium text-muted-foreground">Example</span>
				<textarea
					rows={2}
					value={example}
					onChange={(e) => setExample(e.target.value)}
					placeholder="Optional short example"
					className={fieldClass}
				/>
			</label>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
			<div className="flex items-center justify-end gap-1.5 pt-1">
				<Button type="button" variant="ghost" size="xs" onClick={onCancel} disabled={saving}>
					Cancel
				</Button>
				<Button type="submit" size="xs" disabled={saving}>
					{saving ? "Saving…" : submitLabel}
				</Button>
			</div>
		</form>
	);
}
