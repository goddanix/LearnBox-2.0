"use client";

import { useId, useState } from "react";
import { XIcon } from "lucide-react";
import { cleanTag } from "@/src/core";

/**
 * A card's tags as chips with a box to add one: Enter or a comma adds what is typed, Backspace in the empty box takes the last tag
 * back, a click on × removes one. Tags are case-insensitive, so "exam" next to "Exam" is not added. What is typed but not yet added
 * when the box loses focus is added too — nothing the learner typed is lost on Save.
 */
export function TagInput({ tags, onChange, suggestions = [] }: { tags: readonly string[]; onChange: (tags: string[]) => void; suggestions?: readonly string[] }) {
	const [text, setText] = useState("");
	const listId = useId();

	const add = (raw: string) => {
		const tag = cleanTag(raw);
		setText("");
		if (tag === null || tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return;
		onChange([...tags, tag]);
	};

	return (
		<div className="flex flex-wrap items-center gap-1 rounded-md border bg-background p-1.5" data-testid="card-tags">
			{tags.map((tag) => (
				<span key={tag} data-testid="card-tag" className="inline-flex max-w-full items-center gap-1 rounded bg-accent px-1.5 py-0.5 text-xs">
					<span className="truncate">{tag}</span>
					<button type="button" aria-label={`Remove tag ${tag}`} onClick={() => onChange(tags.filter((t) => t !== tag))} className="text-muted-foreground hover:text-foreground">
						<XIcon className="size-3" />
					</button>
				</span>
			))}
			<input
				type="text"
				value={text}
				list={listId}
				onChange={(e) => {
					const value = e.target.value;
					// a comma ends a tag
					if (value.includes(",")) {
						const parts = value.split(",");
						add(parts[0] ?? "");
						setText(parts.slice(1).join(","));
					} else setText(value);
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter" && text.trim() !== "") {
						e.preventDefault();
						e.stopPropagation();
						add(text);
					} else if (e.key === "Backspace" && text === "" && tags.length > 0) {
						onChange(tags.slice(0, -1));
					}
				}}
				onBlur={() => text.trim() !== "" && add(text)}
				placeholder={tags.length === 0 ? "Add a tag" : "Add"}
				aria-label="Add a tag"
				spellCheck={false}
				autoCapitalize="off"
				data-testid="card-tag-input"
				className="min-w-24 flex-1 bg-transparent px-1 py-0.5 text-xs outline-none placeholder:text-muted-foreground/60"
			/>
			<datalist id={listId}>
				{suggestions.map((s) => (
					<option key={s} value={s} />
				))}
			</datalist>
		</div>
	);
}
