/** Cutting the figures out of lecture pages (src/server/lecture-figures.ts), on a small hand-built PDF. */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { phoneFigureLoader } from "../components/mobile/phone-figures.ts";
import { resetVisionBinary } from "../src/agent/layout/vision.ts";
import { ensureLectureFigures, lectureFigure, lectureIdOfPdf } from "../src/server/lecture-figures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lecture-figures-"));
const folder = path.join(root, "lec_a");
const file = path.join(folder, "source.pdf");
const library = { pdfPath: (id: string) => (id === "lec_a" ? file : null) };
const ocrBefore = process.env.LH_VISION_OCR;

/** US Letter: a filled vector shape and an inline picture on page 1, words only on page 2. */
function figurePdf(): string {
	const first = "0.8 0.2 0.2 rg 300 300 200 150 re f\nq 200 0 0 150 100 100 cm BI /W 2 /H 2 /CS /G /BPC 8 /F /AHx ID 00FFFF00> EI Q";
	const second = "BT /F1 12 Tf 50 740 Td (Only words on this page) Tj ET";
	const page = (contents: number) => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents ${contents} 0 R>>`;
	const stream = (content: string) => `<</Length ${content.length}>>\nstream\n${content}\nendstream`;
	const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2>>", page(6), "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", page(7), stream(first), stream(second)];
	return `%PDF-1.4\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("")}trailer\n<</Root 1 0 R/Size ${objects.length + 1}>>\nstartxref\n0\n%%EOF\n`;
}

before(() => {
	// no text recognition: the test is about cutting, not reading
	process.env.LH_VISION_OCR = path.join(root, "no-ocr");
	resetVisionBinary();
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(file, figurePdf());
});

after(() => {
	if (ocrBefore === undefined) delete process.env.LH_VISION_OCR;
	else process.env.LH_VISION_OCR = ocrBefore;
	resetVisionBinary();
	fs.rmSync(root, { recursive: true, force: true });
});

describe("figures of a lecture", () => {
	it("knows which stored PDF is a lecture", () => {
		assert.equal(lectureIdOfPdf(file, library), "lec_a");
		assert.equal(lectureIdOfPdf(path.join(folder, "other.pdf"), library), null);
		assert.equal(lectureIdOfPdf("/tmp/somewhere/doc.pdf", library), null);
	});

	it("cuts each figure of the pages once and keeps it beside the lecture", async () => {
		const [found, again] = await Promise.all([ensureLectureFigures(file, [2, 1], library), ensureLectureFigures(file, [1], library)]);
		assert.deepEqual(found.map((f) => [f.lecture, f.page, f.n]), [["lec_a", 1, 1], ["lec_a", 1, 2]]);
		assert.deepEqual(again, found);
		const png = lectureFigure("lec_a", 1, 1, library)!;
		assert.deepEqual([...png.slice(1, 4)], [0x50, 0x4e, 0x47], "a PNG");
		const index = JSON.parse(fs.readFileSync(path.join(folder, "figures", "index.json"), "utf-8")) as { pages: Record<string, unknown[]> };
		assert.deepEqual(Object.keys(index.pages).sort(), ["1", "2"]);
		assert.deepEqual(index.pages["2"], [], "looked at, nothing there");
		// a page already looked at is not looked at again
		const stamp = fs.statSync(path.join(folder, "figures", "index.json")).mtimeMs;
		await ensureLectureFigures(file, [1, 2], library);
		assert.equal(fs.statSync(path.join(folder, "figures", "index.json")).mtimeMs, stamp);
	});

	it("has none for other files and unknown addresses", async () => {
		assert.deepEqual(await ensureLectureFigures("/tmp/somewhere/doc.pdf", [1], library), []);
		assert.equal(lectureFigure("lec_a", 1, 9, library), null);
		assert.equal(lectureFigure("lec_b", 1, 1, library), null);
		assert.equal(lectureFigure("../lec_a", 1, 1, library), null);
		assert.equal(lectureFigure("lec_a", Number.NaN, 1, library), null);
	});
});

describe("figures on the phone", () => {
	it("fetches each picture once and tries a failed one again", async () => {
		const asked: string[] = [];
		let ok = false;
		const loader = phoneFigureLoader(
			(f) => `/figure/${f.page}`,
			async (url) => {
				asked.push(url);
				return ok ? new Response(new Uint8Array([1])) : new Response("no", { status: 503 });
			},
		);
		const figure = { lecture: "lec_a", page: 1, n: 1, caption: "", title: "" };
		await assert.rejects(loader.load(figure));
		ok = true;
		const url = await loader.load(figure);
		assert.match(url, /^blob:/);
		assert.equal(await loader.load(figure), url);
		assert.equal(asked.length, 2);
		loader.dispose();
	});
});
