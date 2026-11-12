"use client";

/**
 * The fields of a card as labelled text boxes (HTML, as stored) — the one editor the review screen's card edit and the Cards screen's
 * right pane share. The parent owns the draft; `testPrefix` names the boxes for the tests (`<prefix>-<field>`).
 */
export function FieldsEditor({
	names,
	draft,
	onChange,
	testPrefix,
}: {
	names: readonly string[];
	draft: Readonly<Record<string, string>>;
	onChange: (name: string, value: string) => void;
	testPrefix: string;
}) {
	return (
		<>
			{names.map((name) => (
				<label key={name} className="flex flex-col gap-1">
					<span className="text-xs uppercase tracking-widest text-muted-foreground">{name}</span>
					<textarea
						value={draft[name] ?? ""}
						onChange={(e) => onChange(name, e.target.value)}
						rows={Math.min(12, Math.max(2, (draft[name] ?? "").split("\n").length))}
						spellCheck={false}
						data-testid={`${testPrefix}-${name}`}
						className="w-full resize-y rounded-md border bg-background p-2 font-mono text-sm"
					/>
				</label>
			))}
		</>
	);
}

/** The fields whose text differs from the saved card (name → new text). */
export function changedFields(saved: Readonly<Record<string, string>>, draft: Readonly<Record<string, string>>): Record<string, string> {
	return Object.fromEntries(Object.entries(draft).filter(([name, value]) => value !== saved[name]));
}
