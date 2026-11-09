"use client";

import { LayersIcon } from "lucide-react";
import { SUBDECK_NAME_MAX } from "@/src/core";

/** The select value that stands for "make a new subdeck": it holds a control character, which no subdeck name may (see cleanSubdeckName), so it can never be a real one. */
export const NEW_SUBDECK = "\u0001new";

/**
 * The draft's subdeck field (Learnbox 2.0, 2026-11): once a lesson has a course, ask which subdeck it is
 * for — none, one the course has, or a new one (its name is suggested from what the learner wants to
 * learn and can be changed). The cards made from the lesson go into that subdeck, and the teacher is
 * told to keep the lesson to it.
 */
export function DraftSubdeckControl({
	subdecks,
	choice,
	name,
	onChoice,
	onName,
}: {
	/** The subdecks the chosen course has. */
	subdecks: readonly string[];
	/** "" = none, NEW_SUBDECK = a new one (named by `name`), else one of `subdecks`. */
	choice: string;
	name: string;
	onChoice: (choice: string) => void;
	onName: (name: string) => void;
}) {
	return (
		<div className="flex items-center gap-1.5">
			<label
				data-testid="draft-subdeck"
				className={
					"flex items-center gap-1.5 rounded-full border px-3 py-1.5 font-ui text-xs transition-colors " +
					(choice !== ""
						? "border-border bg-card text-foreground hover:bg-accent"
						: "border-dashed border-border/80 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground")
				}
			>
				<LayersIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
				<select
					aria-label="Subdeck"
					data-testid="draft-subdeck-select"
					value={choice}
					onChange={(e) => onChoice(e.target.value)}
					className="max-w-[14rem] cursor-pointer truncate bg-transparent text-xs outline-none"
				>
					<option value="">No subdeck</option>
					{subdecks.map((s) => (
						<option key={s} value={s}>
							{s}
						</option>
					))}
					<option value={NEW_SUBDECK}>New subdeck…</option>
				</select>
			</label>
			{choice === NEW_SUBDECK && (
				<input
					type="text"
					aria-label="Name of the new subdeck"
					data-testid="draft-subdeck-name"
					value={name}
					maxLength={SUBDECK_NAME_MAX}
					placeholder="Name of the new subdeck"
					onChange={(e) => onName(e.target.value)}
					className="w-72 max-w-full rounded-full border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-muted-foreground/50"
				/>
			)}
		</div>
	);
}
