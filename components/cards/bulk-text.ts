import type { CardBulkResult } from "@/src/core";

const cards = (n: number) => `${n} card${n === 1 ? "" : "s"}`;

/** What the Cards screen says after a bulk action, in a sentence: what changed, and why the rest did not. */
export function bulkNotice(result: CardBulkResult): string {
	const { action, changed, unchanged, missing } = result;
	let text: string;
	if (changed === 0) {
		text = action === "restore" || action === "unarchive" ? "Nothing to bring back." : "Nothing changed — the cards were already like that.";
	} else {
		const done: Record<CardBulkResult["action"], string> = {
			move: `Moved ${cards(changed)}.`,
			"tags-add": `Added tags to ${cards(changed)}.`,
			"tags-remove": `Removed tags from ${cards(changed)}.`,
			"exams-add": `Added ${cards(changed)} to the chosen exams.`,
			"exams-remove": `Took ${cards(changed)} out of the chosen exams.`,
			suspend: `Paused ${cards(changed)}.`,
			unsuspend: `Resumed ${cards(changed)}.`,
			bury: `Buried ${cards(changed)} until tomorrow.`,
			unbury: `Unburied ${cards(changed)}.`,
			importance: `Changed the importance of ${cards(changed)}.`,
			archive: `Archived ${cards(changed)}.`,
			unarchive: result.reset ? `Brought back ${cards(changed)} as new.` : `Brought back ${cards(changed)} from the archive.`,
			unreset: `Gave ${cards(changed)} their progress back.`,
			delete: `Deleted ${cards(changed)}.`,
			restore: `Brought back ${cards(changed)}.`,
		};
		text = done[action];
		if (unchanged > 0) text += ` ${unchanged} ${unchanged === 1 ? "was" : "were"} already like that.`;
	}
	if (missing > 0) text += ` ${missing} not found (the list was out of date).`;
	return text;
}
