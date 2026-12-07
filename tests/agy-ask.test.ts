/**
 * The one-shot Antigravity CLI (`agy`) call and `agy` -> `claude` fallback
 * (src/agent/agy-ask.ts) against FAKE `agy` and `claude` executables. The real
 * `agy` takes the prompt as the `-p=<prompt>` argument (not on stdin) and is
 * limited to reading by deny rules; these tests pin both.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { ClaudeAskError } from "../src/agent/claude-ask.ts";
import { resetClaudeCliCache } from "../src/agent/claude-cli.ts";
import { AGY_DENY_RULES, AGY_MAX_PROMPT_BYTES, agyArgs, agyCliAvailable, agyEnabled, askAgy, askAgyThenClaude, parseAgyResult, resetAgyCliCache } from "../src/agent/agy-ask.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lb-agy-ask-"));
const agyLog = path.join(tmp, "agy-calls.jsonl");
const claudeLog = path.join(tmp, "claude-calls.jsonl");
const fakeAgy = path.join(tmp, "agy");
const fakeClaude = path.join(tmp, "claude");
const cwd = path.join(tmp, "work");

const FAKE_AGY_SOURCE = `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
if (process.env.FAKE_AGY_AUTH_HANG) {
	process.stdout.write("Authentication required. Please visit the URL to log in:\\n");
	setTimeout(() => process.exit(0), 60000);
} else {
	if (process.env.FAKE_AGY_STDERR) process.stderr.write(process.env.FAKE_AGY_STDERR);
	if (process.env.FAKE_AGY_STDOUT !== undefined) process.stdout.write(process.env.FAKE_AGY_STDOUT);
	process.exit(Number(process.env.FAKE_AGY_EXIT ?? 0));
}
`;

const FAKE_CLAUDE_SOURCE = `#!/usr/bin/env node
const fs = require("fs");
let stdin = "";
process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", () => {
	fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args: process.argv.slice(2), stdin }) + "\\n");
	if (process.env.FAKE_CLAUDE_STDOUT !== undefined) process.stdout.write(process.env.FAKE_CLAUDE_STDOUT);
	process.exit(Number(process.env.FAKE_CLAUDE_EXIT ?? 0));
});
`;

/** The shape the real agy 1.5.x prints with --output-format json. */
const agyEnvelope = (response: string, extra: object = {}) => JSON.stringify({ conversation_id: "c1", status: "SUCCESS", response, duration_seconds: 1.5, ...extra });
const claudeEnvelope = (result: string) => JSON.stringify({ type: "result", is_error: false, result, total_cost_usd: 0.01, duration_ms: 1000 });

before(() => {
	fs.mkdirSync(cwd);
	fs.writeFileSync(fakeAgy, FAKE_AGY_SOURCE, { mode: 0o755 });
	fs.writeFileSync(fakeClaude, FAKE_CLAUDE_SOURCE, { mode: 0o755 });
	process.env.FAKE_AGY_LOG = agyLog;
	process.env.FAKE_CLAUDE_LOG = claudeLog;
});

after(() => {
	for (const key of [
		"LEARNBOX_AGY_BIN",
		"LEARNBOX_AGY",
		"LEARNBOX_CLAUDE_BIN",
		"LEARNBOX_AGY_MODEL",
		"FAKE_AGY_LOG",
		"FAKE_CLAUDE_LOG",
		"FAKE_AGY_STDOUT",
		"FAKE_AGY_STDERR",
		"FAKE_AGY_EXIT",
		"FAKE_AGY_AUTH_HANG",
		"FAKE_CLAUDE_STDOUT",
		"FAKE_CLAUDE_EXIT",
	]) {
		delete process.env[key];
	}
	resetAgyCliCache();
	resetClaudeCliCache();
	fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
	process.env.LEARNBOX_AGY_BIN = fakeAgy;
	process.env.LEARNBOX_CLAUDE_BIN = fakeClaude;
	for (const key of [
		"LEARNBOX_AGY",
		"LEARNBOX_AGY_MODEL",
		"FAKE_AGY_STDOUT",
		"FAKE_AGY_STDERR",
		"FAKE_AGY_EXIT",
		"FAKE_AGY_AUTH_HANG",
		"FAKE_CLAUDE_STDOUT",
		"FAKE_CLAUDE_EXIT",
	]) {
		delete process.env[key];
	}
	fs.rmSync(agyLog, { force: true });
	fs.rmSync(claudeLog, { force: true });
	resetAgyCliCache();
	resetClaudeCliCache();
});

const readCalls = (file: string) =>
	fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>) : [];

const request = (over: object = {}) => ({ prompt: "Page 3 prompt", system: "You write questions.", cwd, model: "sonnet", ...over });

const JSON_ANSWER = '{"cards": []}';

describe("parseAgyResult", () => {
	it("reads response (agy), result (Claude envelope) or text from the JSON output", () => {
		assert.equal(parseAgyResult(agyEnvelope("ok1")).text, "ok1");
		assert.equal(parseAgyResult(JSON.stringify({ result: "ok2" })).text, "ok2");
		assert.equal(parseAgyResult(JSON.stringify({ text: "ok3" })).text, "ok3");
		assert.equal(parseAgyResult(agyEnvelope("t", { duration_seconds: 2.5 })).durationMs, 2500);
	});

	it("classifies auth prompts and errors", () => {
		assert.throws(
			() => parseAgyResult("Authentication required. Please visit the URL to log in:"),
			(e) => e instanceof ClaudeAskError && e.kind === "auth",
		);
		assert.throws(
			() => parseAgyResult(JSON.stringify({ is_error: true, result: "429 rate limit" })),
			(e) => e instanceof ClaudeAskError && e.kind === "limit",
		);
		// the real agy's error envelope: status ERROR plus an error string
		assert.throws(
			() => parseAgyResult(JSON.stringify({ status: "ERROR", response: "", error: "Error: empty prompt. Usage: agy --print" })),
			(e) => e instanceof ClaudeAskError && e.kind === "other" && /empty prompt/.test(e.message),
		);
		assert.throws(
			() => parseAgyResult(JSON.stringify({ status: "SUCCESS", response: "  " })),
			(e) => e instanceof ClaudeAskError && /empty response/.test(e.message),
		);
	});
});

describe("agyArgs", () => {
	it("carries the prompt as the last argument, -p=<prompt>, and only allows reading", () => {
		const args = agyArgs("--looks like a flag\nsecond line");
		assert.equal(args[args.length - 1], "-p=--looks like a flag\nsecond line");
		assert.ok(!args.includes("--dangerously-skip-permissions"));
		const settings = JSON.parse(args[args.indexOf("--settings") + 1]!) as { permissions: { deny: string[] } };
		assert.deepEqual(settings.permissions.deny, [...AGY_DENY_RULES]);
		for (const rule of ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"]) assert.ok((settings.permissions.deny as string[]).includes(rule), rule);
		assert.ok(!settings.permissions.deny.some((r) => r.startsWith("read_file")), "reading (the page image) stays allowed");
	});

	it("passes LEARNBOX_AGY_MODEL on", () => {
		process.env.LEARNBOX_AGY_MODEL = "some-model";
		const args = agyArgs("p");
		assert.equal(args[args.indexOf("--model") + 1], "some-model");
	});
});

describe("agyEnabled", () => {
	it("is on by default, off with LEARNBOX_AGY=off, and in tests only with a named binary", () => {
		assert.equal(process.env.NODE_ENV, "test");
		assert.equal(agyEnabled(), true); // the fake is named in LEARNBOX_AGY_BIN
		for (const off of ["off", "0", "false", "OFF"]) {
			process.env.LEARNBOX_AGY = off;
			assert.equal(agyEnabled(), false, off);
			assert.equal(agyCliAvailable(), false, off);
		}
		delete process.env.LEARNBOX_AGY;
		delete process.env.LEARNBOX_AGY_BIN; // tests never reach a real agy on the machine
		assert.equal(agyEnabled(), false);
	});
});

describe("askAgy", () => {
	it("passes system + prompt as the -p= argument (nothing on stdin), read-only, in the request's folder", async () => {
		process.env.FAKE_AGY_STDOUT = agyEnvelope("hello from agy");
		const answer = await askAgy(request());
		assert.equal(answer.text, "hello from agy");

		const [call] = readCalls(agyLog) as Array<{ args: string[]; cwd: string }>;
		assert.ok(call);
		assert.equal(call.args[call.args.length - 1], "-p=<system>\nYou write questions.\n</system>\n\nPage 3 prompt");
		assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(cwd));
		assert.ok(call.args.includes("--output-format"));
		assert.ok(call.args.includes("json"));
		assert.ok(call.args.includes("--settings"));
		assert.ok(!call.args.includes("--dangerously-skip-permissions"));
	});

	it("leaves out the system block when there is none", async () => {
		process.env.FAKE_AGY_STDOUT = agyEnvelope("x");
		await askAgy(request({ system: "  " }));
		const [call] = readCalls(agyLog) as Array<{ args: string[] }>;
		assert.equal(call!.args[call!.args.length - 1], "-p=Page 3 prompt");
	});

	it("refuses a request too large for one argument without starting agy", async () => {
		await assert.rejects(
			askAgy(request({ prompt: "x".repeat(AGY_MAX_PROMPT_BYTES + 1) })),
			(e) => e instanceof ClaudeAskError && /too large/.test(e.message),
		);
		assert.equal(readCalls(agyLog).length, 0);
	});

	it("kills agy immediately instead of hanging when it prompts for login", async () => {
		process.env.FAKE_AGY_AUTH_HANG = "1";
		await assert.rejects(
			askAgy(request({ timeoutMs: 10000 })),
			(e) => e instanceof ClaudeAskError && e.kind === "auth",
		);
	});
});

describe("askAgyThenClaude", () => {
	it("uses agy first when it answers with JSON and does not call claude", async () => {
		process.env.FAKE_AGY_STDOUT = agyEnvelope(JSON_ANSWER);
		process.env.FAKE_CLAUDE_STDOUT = claudeEnvelope("from claude");

		const answer = await askAgyThenClaude(request());
		assert.equal(answer.text, JSON_ANSWER);
		assert.equal(readCalls(agyLog).length, 1);
		assert.equal(readCalls(claudeLog).length, 0);
	});

	it("takes a fenced JSON answer from agy", async () => {
		process.env.FAKE_AGY_STDOUT = agyEnvelope('Here you go:\n```json\n{"a": 1}\n```');
		const answer = await askAgyThenClaude(request());
		assert.match(answer.text, /"a": 1/);
		assert.equal(readCalls(claudeLog).length, 0);
	});

	it("asks claude when agy answers with something that is not JSON", async () => {
		process.env.FAKE_AGY_STDOUT = agyEnvelope("Sorry, I cannot do that.");
		process.env.FAKE_CLAUDE_STDOUT = claudeEnvelope(JSON_ANSWER);

		const answer = await askAgyThenClaude(request());
		assert.equal(answer.text, JSON_ANSWER);
		assert.equal(readCalls(agyLog).length, 1);
		assert.equal(readCalls(claudeLog).length, 1);
	});

	it("falls back to claude when agy is missing, unauthenticated, or fails", async () => {
		process.env.FAKE_CLAUDE_STDOUT = claudeEnvelope("from claude fallback");

		process.env.LEARNBOX_AGY_BIN = path.join(tmp, "does-not-exist");
		const missingFallback = await askAgyThenClaude(request());
		assert.equal(missingFallback.text, "from claude fallback");
		assert.equal(readCalls(claudeLog).length, 1);

		process.env.LEARNBOX_AGY_BIN = fakeAgy;
		process.env.FAKE_AGY_AUTH_HANG = "1";
		const authFallback = await askAgyThenClaude(request());
		assert.equal(authFallback.text, "from claude fallback");
		assert.equal(readCalls(claudeLog).length, 2);

		delete process.env.FAKE_AGY_AUTH_HANG;
		process.env.FAKE_AGY_STDOUT = JSON.stringify({ status: "ERROR", response: "", error: "boom" });
		const errorFallback = await askAgyThenClaude(request());
		assert.equal(errorFallback.text, "from claude fallback");
		assert.equal(readCalls(claudeLog).length, 3);
	});

	it("goes straight to claude when LEARNBOX_AGY is off", async () => {
		process.env.LEARNBOX_AGY = "off";
		process.env.FAKE_AGY_STDOUT = agyEnvelope(JSON_ANSWER);
		process.env.FAKE_CLAUDE_STDOUT = claudeEnvelope("from claude");

		const answer = await askAgyThenClaude(request());
		assert.equal(answer.text, "from claude");
		assert.equal(readCalls(agyLog).length, 0);
	});

	it("does not fall back to claude when aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		process.env.FAKE_CLAUDE_STDOUT = claudeEnvelope("should not run");

		await assert.rejects(
			askAgyThenClaude(request({ signal: controller.signal })),
			(e) => e instanceof ClaudeAskError && e.kind === "aborted",
		);
		assert.equal(readCalls(claudeLog).length, 0);
	});
});
