/**
 * Take the tags Claude invented off the PDF cards (Learnbox 2.0): topic keywords like "Anatomie", "Muscles", "Hand" that older card
 * runs gave to every card. What stays: the `Create::…` tags (where a card came from), the vocabulary type tag, and every tag of
 * cards that did not come from a PDF.
 *
 *   strip-ai-tags --data-dir <dir> [--backup-dir <dir>] [--apply]
 *
 * Without --apply it only looks: counts the cards and tags and changes nothing. With --apply it refuses while the desktop app is
 * running on the data folder, copies cards.jsonl into the backup folder (default: beside the data folder), then appends the changed
 * cards to the ledger like any edit and checks the result.
 *
 * Exit 0; a usage error exits 2, any other failure 1 (message on stderr).
 */

import { formatReport, parseStripArgs, runStripTags, StripUsageError } from "../src/server/strip-ai-tags.ts";

try {
	process.stdout.write(`${formatReport(runStripTags(parseStripArgs(process.argv.slice(2))))}\n`);
} catch (e) {
	process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
	process.exit(e instanceof StripUsageError ? 2 : 1);
}
