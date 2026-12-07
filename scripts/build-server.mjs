/**
 * build-server.mjs — curate the Electron shell's server payload.
 *
 * `next build` (output: "standalone") produces .next/standalone/ with
 * server.js + the traced node_modules subset, but leaves two pieces
 * outside that the docs require us to copy: public/ and .next/static/.
 * This script finishes the job and sanity-checks the result — including
 * the exclusion that keeps the repo's real data/ OUT of the bundle
 * (see next.config.ts outputFileTracingExcludes). It also removes two
 * exact build-only paths the tracer sweeps in: old installers and the
 * development Electron runtime. Broad trace exclusions break externals.
 */
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");

const copyTree = (from, to) => {
	fs.cpSync(from, to, { recursive: true });
};

const exists = (p) => fs.existsSync(p);

if (!exists(path.join(STANDALONE, "server.js"))) {
	console.error("[build-server] .next/standalone/server.js missing — run `next build` first (output: 'standalone').");
	process.exit(1);
}

// 1) Static assets: public/ → standalone/public, .next/static → standalone/.next/static
const staticFrom = path.join(ROOT, ".next", "static");
const staticTo = path.join(STANDALONE, ".next", "static");
if (!exists(staticFrom)) {
	console.error("[build-server] .next/static missing — the build looks incomplete.");
	process.exit(1);
}
copyTree(staticFrom, staticTo);
if (exists(path.join(ROOT, "public"))) {
	copyTree(path.join(ROOT, "public"), path.join(STANDALONE, "public"));
}

// 2) Safety: the repo's real data/ must NEVER ride along in the bundle.
// outputFileTracingExcludes keeps it out of every route's trace, but Next
// never applies it to the instrumentation entry (instrumentation.ts → the
// phone gateway → config.ts' data paths): that trace lists the repo's data/
// and Next copies it (found 2026-11-06). So: prove that no OTHER trace lists
// data/ (a route that leaks still fails the build), drop the copy the
// instrumentation trace made, then check that nothing is left.
const leakedData = path.join(STANDALONE, "data");
const repoData = path.join(ROOT, "data");
const traceFiles = (dir) =>
	(exists(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return traceFiles(full);
		return entry.name.endsWith(".nft.json") ? [full] : [];
	});
const nextDir = path.join(ROOT, ".next");
const traces = [
	...traceFiles(path.join(nextDir, "server")),
	...(exists(nextDir) ? fs.readdirSync(nextDir) : []).filter((name) => name.endsWith(".nft.json")).map((name) => path.join(nextDir, name)),
];
for (const trace of traces) {
	if (path.basename(trace) === "instrumentation.js.nft.json") continue;
	const { files } = JSON.parse(fs.readFileSync(trace, "utf8"));
	const hit = files.find((file) => path.resolve(path.dirname(trace), file).startsWith(repoData + path.sep));
	if (hit) {
		console.error(`[build-server] REFUSING: ${path.relative(ROOT, trace)} lists the repo's data/ (${hit}) — repo session data would ship in the app.`);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}
if (exists(leakedData)) {
	fs.rmSync(leakedData, { recursive: true, force: true });
	console.log("[build-server] removed data/ copied by the instrumentation trace");
}
if (exists(leakedData)) {
	console.error("[build-server] REFUSING: standalone contains a data/ directory — repo session data would ship in the app.");
	console.error("             Check outputFileTracingExcludes in next.config.ts.");
	process.exit(1);
}

// 2a) The same instrumentation trace lists the repo ROOT since the exam
// migration (2026-12-07: instrumentation.ts → src/server/exam-migration.ts,
// whose backup goes beside the data folder, path.dirname(dataDir)) — and
// with it the dev secrets that outputFileTracingExcludes keeps out of every
// route's trace. Same rule as data/: a secret that ONLY the instrumentation
// trace lists is dropped from the standalone; one a route's own trace lists
// is a real leak and stays, so 2b below refuses it.
const SECRET_NAME = /^(auth\.json|\.env|\.env\.local|(chatgpt|github-copilot|xai)-credentials\.json.*)$/;
const isInstrumentation = (trace) => path.basename(trace) === "instrumentation.js.nft.json";
const secretsListed = (trace) =>
	JSON.parse(fs.readFileSync(trace, "utf8"))
		.files.map((file) => path.resolve(path.dirname(trace), file))
		.filter((file) => path.dirname(file) === ROOT && SECRET_NAME.test(path.basename(file)))
		.map((file) => path.basename(file));
const routeSecrets = new Set(traces.filter((trace) => !isInstrumentation(trace)).flatMap(secretsListed));
for (const name of new Set(traces.filter(isInstrumentation).flatMap(secretsListed))) {
	const copy = path.join(STANDALONE, name);
	if (routeSecrets.has(name) || !exists(copy)) continue;
	fs.rmSync(copy, { force: true });
	console.log(`[build-server] removed ${name} copied by the instrumentation trace`);
}

// 2b) Safety: the repo's dev SECRETS must never ride along either — the
// same trace sweep that catches data/ shipped the repo-root auth.json
// (the DEV BYOK key store, 0600) byte-identical into the DMG (caught in
// the 2026-10-08 payload audit; excluded in next.config.ts — this guard
// makes a regression loud instead of silent).
const subscriptionSecrets = fs.readdirSync(STANDALONE).filter((name) => /^(chatgpt|github-copilot|xai)-credentials\.json/.test(name));
for (const secret of ["auth.json", ...subscriptionSecrets, ".env", ".env.local"]) {
	if (exists(path.join(STANDALONE, secret))) {
		console.error(`[build-server] REFUSING: standalone contains ${secret} — dev secrets would ship in the app.`);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}

// 2c) Payload curation (2026-10-11): the trace sweep can copy repo-root
// dist/ (previous installers, recursively) and the development Electron
// runtime (the demo helper's dev-only require). Neither belongs in the
// server: packaged helpers use process.execPath, the app's own binary.
// Remove ONLY these standalone-root paths AFTER tracing — excluding a
// generic dist/** earlier broke pi-ai / pi-agent-core's runtime dist/.
// Never touch ROOT/dist or ROOT/node_modules/electron (the running app
// and the build runtime); native canvas/resvg packages stay untouched.
for (const extra of ["dist", path.join("node_modules", "electron")]) {
	const target = path.join(STANDALONE, extra);
	if (exists(target)) {
		fs.rmSync(target, { recursive: true, force: true });
		console.log(`[build-server] removed build-only payload: ${extra}`);
	}
}

// 3) Sanity: the runtime-read prompt assets must be present (the teacher
//    agent reads them from disk at request time).
for (const asset of [
	path.join("src", "agent", "system-prompt.md"),
	path.join("src", "agent", "prompts", "teacher", "20-teaching.md"),
]) {
	if (!exists(path.join(STANDALONE, asset))) {
		console.error(`[build-server] prompt asset missing from the trace: ${asset}`);
		process.exit(1);
	}
}

console.log("[build-server] server payload ready:", STANDALONE);