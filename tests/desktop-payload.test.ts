/** Run the real payload-curation script in throwaway repository fixtures. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";

const source = fs.readFileSync(new URL("../scripts/build-server.mjs", import.meta.url), "utf8");
const STANDALONE = path.join(".next", "standalone");
const PROMPT = path.join("src", "agent", "system-prompt.md");

function withPayload(test: (fixture: {
	root: string;
	write: (relative: string, content?: string) => void;
	run: () => ReturnType<typeof spawnSync>;
}) => void) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-payload-test-"));
	const write = (relative: string, content = "fixture") => {
		const target = path.join(root, relative);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, content);
	};
	try {
		write(path.join("scripts", "build-server.mjs"), source);
		write(path.join(STANDALONE, "server.js"));
		write(path.join(".next", "static", "runtime.js"));
		write(path.join("public", "asset.txt"));
		write(path.join(STANDALONE, PROMPT));
		write(path.join(STANDALONE, "src", "agent", "prompts", "teacher", "20-teaching.md"));
		test({ root, write, run: () => spawnSync(process.execPath, [path.join(root, "scripts", "build-server.mjs")], {
			cwd: root, encoding: "utf8", timeout: 10_000,
		}) });
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

describe("desktop standalone payload", () => {
	it("removes only traced installers/dev Electron, preserving runtime dist/ and native binaries", () => {
		withPayload(({ root, write, run }) => {
			for (const extra of [path.join("dist", "old.app", "nested.dmg"), path.join("node_modules", "electron", "dist", "electron.exe")]) {
				// BOTH copies exist: curation must not touch the real repo's build/runtime.
				write(extra);
				write(path.join(STANDALONE, extra));
			}
			const runtime = [
				"node_modules/@earendil-works/pi-ai/dist/index.js",
				"node_modules/@earendil-works/pi-agent-core/dist/index.js",
				"node_modules/@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node",
				"node_modules/@resvg/resvg-js-win32-x64-msvc/resvgjs.win32-x64-msvc.node",
				"node_modules/electron-updater/out/main.js",
			];
			for (const file of runtime) write(path.join(STANDALONE, file));
			const result = run();
			assert.equal(result.status, 0, String(result.stderr));
			assert.equal(fs.existsSync(path.join(root, STANDALONE, "dist")), false);
			assert.equal(fs.existsSync(path.join(root, STANDALONE, "node_modules", "electron")), false);
			assert.ok(fs.existsSync(path.join(root, "dist", "old.app", "nested.dmg")));
			assert.ok(fs.existsSync(path.join(root, "node_modules", "electron", "dist", "electron.exe")));
			for (const file of runtime) assert.ok(fs.existsSync(path.join(root, STANDALONE, file)), file);
			assert.ok(fs.existsSync(path.join(root, STANDALONE, ".next", "static", "runtime.js")));
			assert.ok(fs.existsSync(path.join(root, STANDALONE, "public", "asset.txt")));
		});
	});

	it("accepts a clean payload and is idempotent", () => {
		withPayload(({ run }) => {
			for (let i = 0; i < 2; i++) {
				const result = run();
				assert.equal(result.status, 0, String(result.stderr));
				assert.match(String(result.stdout), /server payload ready/);
			}
		});
	});

	it("still refuses leaked developer keys", () => {
		for (const leaked of ["auth.json", ".env", ".env.local"]) {
			withPayload(({ write, run }) => {
				write(path.join(STANDALONE, leaked));
				const result = run();
				assert.equal(result.status, 1, leaked);
				assert.match(String(result.stderr), /REFUSING/);
			});
		}
	});

	it("drops the data/ copy the instrumentation trace makes, and refuses when a route's own trace lists the repo's data/", () => {
		const listing = (up: number) => JSON.stringify({ version: 1, files: [`${"../".repeat(up)}data/chat.json`] });
		// only instrumentation.ts (the phone gateway's resume) lists data/: Next copies it into the standalone, nothing ships it on purpose
		withPayload(({ root, write, run }) => {
			write(path.join(STANDALONE, "data", "chat.json"));
			write(path.join(".next", "server", "instrumentation.js.nft.json"), listing(2));
			const result = run();
			assert.equal(result.status, 0, String(result.stderr));
			assert.equal(fs.existsSync(path.join(root, STANDALONE, "data")), false, "the copy is removed");
			assert.match(String(result.stdout), /removed data\/ copied by the instrumentation trace/);
		});
		// a route's trace that lists the repo's data/ is a real leak: the build stops
		withPayload(({ write, run }) => {
			write(path.join(STANDALONE, "data", "chat.json"));
			write(path.join(".next", "server", "app", "api", "x", "route.js.nft.json"), listing(5));
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING: .*route\.js\.nft\.json lists the repo's data\//);
		});
	});

	it("drops the dev secrets only the instrumentation trace lists (the exam migration traces the repo root), and refuses one a route's trace lists", () => {
		const secrets = ["chatgpt-credentials.json", "auth.json", ".env.local"];
		const listing = (up: number, names: string[]) => JSON.stringify({ version: 1, files: names.map((name) => `${"../".repeat(up)}${name}`) });
		// only instrumentation.ts lists them: Next copied them, nothing ships them on purpose
		withPayload(({ root, write, run }) => {
			for (const name of secrets) write(path.join(STANDALONE, name), "fixture-not-real");
			write(path.join(".next", "server", "instrumentation.js.nft.json"), listing(2, [...secrets, "package.json"]));
			const result = run();
			assert.equal(result.status, 0, String(result.stderr));
			for (const name of secrets) {
				assert.equal(fs.existsSync(path.join(root, STANDALONE, name)), false, `${name} is removed`);
				assert.match(String(result.stdout), new RegExp(`removed ${name.replace(/\./g, "\\.")} copied by the instrumentation trace`));
			}
		});
		// a route's own trace lists the secret too: a real leak, the build stops
		withPayload(({ root, write, run }) => {
			write(path.join(STANDALONE, "chatgpt-credentials.json"), "fixture-not-real");
			write(path.join(".next", "server", "instrumentation.js.nft.json"), listing(2, ["chatgpt-credentials.json"]));
			write(path.join(".next", "server", "app", "api", "x", "route.js.nft.json"), listing(5, ["chatgpt-credentials.json"]));
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING: standalone contains chatgpt-credentials\.json/);
			assert.ok(fs.existsSync(path.join(root, STANDALONE, "chatgpt-credentials.json")));
		});
		// a secret in the standalone that no trace explains is refused as before
		withPayload(({ write, run }) => {
			write(path.join(STANDALONE, "chatgpt-credentials.json"), "fixture-not-real");
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /REFUSING: standalone contains chatgpt-credentials\.json/);
		});
	});

	it("still refuses a missing runtime prompt asset", () => {
		withPayload(({ root, run }) => {
			fs.rmSync(path.join(root, STANDALONE, PROMPT));
			const result = run();
			assert.equal(result.status, 1);
			assert.match(String(result.stderr), /prompt asset missing/);
		});
	});
});
