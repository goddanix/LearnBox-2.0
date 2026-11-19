/**
 * PDF documents are opened and closed in one place (src/agent/subagents/pdf-docs.ts): pdfjs shares one
 * pointer, in the whole process, with the document opened last, and tearing that document down while
 * another one is open stalls the other one's image decoding for good (a cards job sat on "Waiting").
 * So the document opened last is kept until that is safe.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { heldPdfCount, openPdf } from "../src/agent/subagents/pdf-docs.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-docs-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function onePagePdf(): string {
	const content = "BT /F1 12 Tf 50 740 Td (Hello) Tj ET";
	const objects = [
		"<</Type/Catalog/Pages 2 0 R>>",
		"<</Type/Pages/Kids[3 0 R]/Count 1>>",
		"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
		"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
		`<</Length ${content.length}>>\nstream\n${content}\nendstream`,
	];
	const body = objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("");
	return `%PDF-1.4\n${body}trailer\n<</Root 1 0 R/Size ${objects.length + 1}>>\nstartxref\n0\n%%EOF\n`;
}

const file = path.join(root, "one.pdf");
fs.writeFileSync(file, onePagePdf());
const garbage = path.join(root, "garbage.pdf");
fs.writeFileSync(garbage, "this is not a PDF");

describe("openPdf", () => {
	it("opens a document, reads it and tears it down when nothing else is open", async () => {
		const pdf = await openPdf(file);
		assert.equal(pdf.doc.numPages, 1);
		assert.equal(heldPdfCount(), 1);
		await pdf.release();
		assert.equal(heldPdfCount(), 0);
	});

	it("keeps the document opened last while another one is still open", async () => {
		const first = await openPdf(file);
		const second = await openPdf(file);
		await second.release();
		assert.equal(heldPdfCount(), 2, "the second one is parked, not torn down");
		assert.equal((await second.doc.getPage(1)).pageNumber, 1, "a parked document still works");
		await first.release();
		assert.equal(heldPdfCount(), 0, "nothing is in use any more, so both go");
	});

	it("tears an older closed document down once a newer one has been opened", async () => {
		const first = await openPdf(file);
		const second = await openPdf(file);
		await first.release();
		assert.equal(heldPdfCount(), 1, "the first one is not the one pdfjs points to");
		await second.release();
		assert.equal(heldPdfCount(), 0);
	});

	it("parks at most one closed document while a long-running one stays open", async () => {
		const session = await openPdf(file);
		for (let i = 0; i < 5; i++) {
			const read = await openPdf(file);
			await read.release();
			assert.ok(heldPdfCount() <= 2, `held ${heldPdfCount()} after read ${i + 1}`);
		}
		await session.release();
		assert.equal(heldPdfCount(), 0);
	});

	it("takes releasing twice in its stride", async () => {
		const first = await openPdf(file);
		const second = await openPdf(file);
		await first.release();
		await first.release();
		await second.release();
		assert.equal(heldPdfCount(), 0);
	});

	it("leaves nothing behind for a file that is not a PDF", async () => {
		await assert.rejects(openPdf(garbage));
		assert.equal(heldPdfCount(), 0);
	});

	it("parks a failed open like any other document while one is in use", async () => {
		const session = await openPdf(file);
		await assert.rejects(openPdf(garbage));
		assert.equal(heldPdfCount(), 2, "the failed one is the one opened last, so it waits");
		const next = await openPdf(file);
		assert.equal(heldPdfCount(), 2, "opening the next document tears the failed one down");
		await next.release();
		await session.release();
		assert.equal(heldPdfCount(), 0);
	});

	it("opens several documents at once without mixing them up", async () => {
		const all = await Promise.all([1, 2, 3, 4].map(() => openPdf(file)));
		assert.deepEqual(all.map((p) => p.doc.numPages), [1, 1, 1, 1]);
		await Promise.all(all.map((p) => p.release()));
		assert.equal(heldPdfCount(), 0);
	});
});
