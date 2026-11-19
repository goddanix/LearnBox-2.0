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
import { type PaintablePage, renderPageRaster } from "../src/agent/layout/render.ts";
import { heldPdfCount, openPdf, wasmDir } from "../src/agent/subagents/pdf-docs.ts";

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

describe("JPEG 2000 pictures", () => {
	// The photographs of a Thieme atlas are JPEG 2000: pdfjs decodes them with a wasm file. Without the `wasmUrl` it
	// left every one of them out of the page render, silently, and card pages showed their labels without the bones.
	const red16x16 = Buffer.from(
		"AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAEAAAABAAAwcHAAAAAAAPY29scgEAAAAAABAAAACtanAyY/9P/1EALwAAAAAAEAAAABAAAAAAAAAAAAAAABAAAAAQAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAQEBAAB/1wAEEBASEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAKQAB/5PPtAgBw8+0CAgfz7QICB+AgICAgICAgICAgID/2Q==",
		"base64",
	);

	function jpxPdf(): Buffer {
		const content = "q 100 0 0 100 50 592 cm /Im1 Do Q"; // 100 pt square, lower left corner at (50, 592): top left of the page
		const parts: Buffer[] = [];
		const offsets: number[] = [];
		let length = 0;
		const add = (b: Buffer | string) => {
			const buf = typeof b === "string" ? Buffer.from(b, "latin1") : b;
			parts.push(buf);
			length += buf.length;
		};
		add("%PDF-1.5\n");
		const object = (n: number, body: Buffer | string) => {
			offsets[n] = length;
			add(`${n} 0 obj\n`);
			add(body);
			add("\nendobj\n");
		};
		object(1, "<</Type/Catalog/Pages 2 0 R>>");
		object(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>");
		object(3, "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</XObject<</Im1 4 0 R>>>>/Contents 5 0 R>>");
		object(4, Buffer.concat([Buffer.from(`<</Type/XObject/Subtype/Image/Width 16/Height 16/Filter/JPXDecode/Length ${red16x16.length}>>\nstream\n`, "latin1"), red16x16, Buffer.from("\nendstream", "latin1")]));
		object(5, `<</Length ${content.length}>>\nstream\n${content}\nendstream`);
		const xref = length;
		add(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
		add(`trailer\n<</Root 1 0 R/Size 6>>\nstartxref\n${xref}\n%%EOF\n`);
		return Buffer.concat(parts);
	}

	it("points pdfjs at the decoders' wasm files", () => {
		assert.ok(wasmDir().endsWith("/"));
		assert.ok(fs.existsSync(path.join(wasmDir(), "openjpeg.wasm")));
	});

	it("paints a JPEG 2000 picture into the page render", async () => {
		const jpx = path.join(root, "jpx.pdf");
		fs.writeFileSync(jpx, jpxPdf());
		const pdf = await openPdf(jpx);
		try {
			const raster = await renderPageRaster((await pdf.doc.getPage(1)) as unknown as PaintablePage, 1);
			const at = (x: number, y: number) => {
				const i = (y * raster.width + x) * 4;
				return [raster.data[i]!, raster.data[i + 1]!, raster.data[i + 2]!];
			};
			const [r = 0, g = 0, b = 0] = at(100, 150); // inside the picture
			assert.ok(r > 180 && g < 80 && b < 80, `expected the red picture, got rgb(${r}, ${g}, ${b})`);
			assert.deepEqual(at(400, 400), [255, 255, 255], "and white around it");
		} finally {
			await pdf.release();
		}
	});
});
