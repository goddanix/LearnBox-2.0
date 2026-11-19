/**
 * Opening and closing PDF documents with pdfjs — the one place that does it.
 *
 * Why it is not just `getDocument()` … `task.destroy()` at every call site: pdfjs keeps ONE pointer
 * in the process (the wasm image decoders' `#handler`) to the message handler of the document
 * opened last, and the decoders for JPEG 2000 / JBIG2 images fetch their wasm files through it, the
 * first time they are needed and again after any document is torn down. Tear down the document
 * that was opened last while another one is still open, and that pointer is dead: the other
 * document's next image decode is never answered and its page render never finishes. A cards job
 * sat on "Waiting" for good because of it (its layout reads closed their documents while the
 * page workers were about to render).
 *
 * So a document is torn down only when that cannot hurt: the one opened last stays open (idle)
 * until another document is opened after it, or until no document is in use any more.
 *
 * The state lives on globalThis: Next may load this module once per route bundle, and the rule is
 * about the process, not about one copy of the module.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

type PdfjsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type LoadingTask = ReturnType<PdfjsModule["getDocument"]>;
export type PdfDocument = Awaited<LoadingTask["promise"]>;

interface Entry {
	task: LoadingTask;
	released: boolean;
}

interface Pool {
	entries: Set<Entry>;
	/** The document opened last — the one pdfjs's shared pointer belongs to. */
	latest: Entry | undefined;
	/** Documents are opened one after the other, so "opened last" is unambiguous. */
	creating: Promise<unknown>;
}

const shared = globalThis as typeof globalThis & { __lbPdfPool?: Pool };

function poolOf(): Pool {
	return (shared.__lbPdfPool ??= { entries: new Set(), latest: undefined, creating: Promise.resolve() });
}

/** Standard-font data dir (live-smoke finding 2026-09-19: without it pdfjs
 *  warns and falls back on non-embedded standard fonts — Helvetica, Times…).
 *  The node side takes a plain filesystem path, shared by text and rendering.
 *  pdfjs checks endsWith("/") even on Windows: use a literal trailing slash,
 *  NOT path.sep ("\\" on Windows). Node fs accepts this path on every OS. */
export function standardFontsDir(): string {
	return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "pdfjs-dist", "standard_fonts") + "/";
}

/** The decoders' wasm files (JPEG 2000 = most photographs in a Thieme atlas, JBIG2, qcms colour). Without this
 *  `wasmUrl` pdfjs cannot start those decoders in node and leaves such an image out of the render — silently
 *  (verbosity 0): the figure of a card page was missing its bones, only the labels and leader lines were there.
 *  Trailing slash like standardFontsDir. */
export function wasmDir(): string {
	return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "pdfjs-dist", "wasm") + "/";
}

export interface OpenPdf {
	pdfjs: PdfjsModule;
	doc: PdfDocument;
	/** Done with the document: it is torn down as soon as that is safe. Calling it twice is harmless. */
	release(): Promise<void>;
}

/** Open a PDF file. The legacy pdfjs build runs on a main-thread fake worker in plain node (no
 *  workerSrc needed); verbosity 0 = errors only — scanned PDFs (JBIG2 XObjects) otherwise flood
 *  the log with per-page warnings (live-smoke finding 2026-09-19). Always `release()` it. */
export async function openPdf(filePath: string): Promise<OpenPdf> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const data = new Uint8Array(await fs.readFile(filePath));
	const pool = poolOf();
	const created = pool.creating.then(async () => {
		const task = pdfjs.getDocument({ data, standardFontDataUrl: standardFontsDir(), wasmUrl: wasmDir(), verbosity: 0 });
		const entry: Entry = { task, released: false };
		pool.entries.add(entry);
		try {
			return { entry, doc: await task.promise };
		} catch (err) {
			entry.released = true;
			throw err;
		} finally {
			// the pointer moves to this document once its worker is set up, success or not
			pool.latest = entry;
		}
	});
	pool.creating = created.catch(() => undefined);
	let opened: { entry: Entry; doc: PdfDocument };
	try {
		opened = await created;
	} catch (err) {
		await sweep(pool);
		throw err;
	}
	const { entry, doc } = opened;
	await sweep(pool); // an older document that was closed in the meantime can go now
	return {
		pdfjs,
		doc,
		async release() {
			if (entry.released) return;
			entry.released = true;
			await sweep(pool);
		},
	};
}

/** How many documents are still held — open ones, plus a closed one parked until it is safe to tear it down. */
export function heldPdfCount(): number {
	return poolOf().entries.size;
}

/** Tear down the documents that are done with and safe to tear down. */
async function sweep(pool: Pool): Promise<void> {
	const everyoneDone = [...pool.entries].every((e) => e.released);
	for (const entry of [...pool.entries]) {
		if (!entry.released) continue;
		if (entry === pool.latest && !everyoneDone) continue;
		pool.entries.delete(entry);
		if (pool.latest === entry) pool.latest = undefined;
		await entry.task.destroy().catch(() => {});
	}
}
