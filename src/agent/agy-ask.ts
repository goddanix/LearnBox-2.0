import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseModelJson } from "../core/create.ts";
import {
	askClaude,
	ClaudeAskError,
	type AskClaude,
	type ClaudeAskErrorKind,
	type AskClaudeResult,
} from "./claude-ask.ts";

/**
 * One-shot Antigravity CLI (`agy`) calls for the Create jobs (cards, MC tests,
 * practice quizzes, notes, courses, lessons, audio). Same seam as `askClaude`;
 * `askAgyThenClaude` tries `agy` first and falls back to `askClaude` whenever
 * `agy` is switched off, missing, not signed in, too slow, or its answer is not
 * the JSON the job needs (2026-12, Antigravity's idea, reviewed and hardened).
 *
 * What the review changed, checked against the real `agy` 1.5.x:
 * - the prompt goes in as the `-p=<prompt>` argument: `agy` ignores stdin and
 *   answers "empty prompt" to a bare `-p`, so the first version never worked;
 * - the call may only READ (the page image in its folder): write, command, URL
 *   and MCP tools are denied by a settings object, and `--dangerously-skip-permissions`
 *   is gone. A PDF is untrusted text, and a headless `agy` otherwise writes files
 *   anywhere on the Mac when a page tells it to;
 * - an answer that does not parse as JSON counts as a failure (the Claude call then
 *   answers instead of the job's repair retry asking `agy` again);
 * - `LEARNBOX_AGY=off` switches it off; tests never reach the real `agy` (they must
 *   name a fake one in `LEARNBOX_AGY_BIN`).
 *
 * Known limits: the requested model is ignored (`LEARNBOX_AGY_MODEL` picks one for
 * `agy`), and `agy` keeps every conversation in ~/.gemini/antigravity-cli (its own
 * history; `agy conversations clean` removes it). Reading is not restricted to the
 * job's folder, as it is for the Claude call's Read tool.
 */

const DEFAULT_TIMEOUT_MS = 7 * 60_000;
const BINARY_RECHECK_MS = 10_000;
/** The prompt travels as one argument; far below macOS's 1 MB limit for arguments and environment together. */
export const AGY_MAX_PROMPT_BYTES = 400_000;

/** Only reading is allowed: no files written, no commands, no URLs, no MCP tools. */
export const AGY_DENY_RULES = ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] as const;

let binaryCache: { path: string | null; at: number } | undefined;

function isExecutable(file: string): boolean {
	try {
		fs.accessSync(file, fs.constants.X_OK);
		return fs.statSync(file).isFile();
	} catch {
		return false;
	}
}

/** Is the `agy` first path on? Off with `LEARNBOX_AGY=off|0|false`; in tests only when a fake binary is named. */
export function agyEnabled(): boolean {
	if (/^(off|0|false|no)$/i.test(process.env.LEARNBOX_AGY ?? "")) return false;
	if (process.env.NODE_ENV === "test" && !process.env.LEARNBOX_AGY_BIN) return false;
	return true;
}

/** Where `agy` lives. Mirrors `resolveClaudeBinary` for packaged Electron apps. */
export function resolveAgyBinary(): string | null {
	if (process.env.LEARNBOX_AGY_BIN) {
		const explicit = process.env.LEARNBOX_AGY_BIN;
		return isExecutable(explicit) ? explicit : null;
	}
	if (binaryCache && Date.now() - binaryCache.at < BINARY_RECHECK_MS) return binaryCache.path;
	const home = os.homedir();
	const candidates: string[] = [];
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (dir) candidates.push(path.join(dir, "agy"));
	}
	candidates.push(
		path.join(home, ".local", "bin", "agy"),
		"/opt/homebrew/bin/agy",
		"/usr/local/bin/agy",
		path.join(home, ".volta", "bin", "agy"),
	);
	try {
		const nvm = path.join(home, ".nvm", "versions", "node");
		for (const version of fs.readdirSync(nvm).sort().reverse()) {
			candidates.push(path.join(nvm, version, "bin", "agy"));
		}
	} catch {
		/* no nvm */
	}
	let found = candidates.find(isExecutable) ?? null;
	if (!found) {
		try {
			const out = execFileSync(/*turbopackIgnore: true*/ process.env.SHELL || "/bin/zsh", ["-lc", "command -v agy"], {
				encoding: "utf8",
				timeout: 5000,
				stdio: ["ignore", "pipe", "ignore"],
			}).trim();
			const last = out.split("\n").pop() ?? "";
			if (last && isExecutable(last)) found = last;
		} catch {
			/* no login-shell hit */
		}
	}
	binaryCache = { path: found, at: Date.now() };
	return found;
}

export function agyCliAvailable(): boolean {
	return agyEnabled() && resolveAgyBinary() !== null;
}

/** Test seam: forget the cached binary lookup. */
export function resetAgyCliCache(): void {
	binaryCache = undefined;
}

export function isAgyAuthPrompt(text: string): boolean {
	return /Authentication required|Please sign in|Not logged in|Please visit the URL to log in/i.test(text);
}

function classifyAgyError(message: string): ClaudeAskErrorKind {
	if (isAgyAuthPrompt(message) || /unauthorized|401|403/i.test(message)) return "auth";
	if (/rate limit|quota|resource exhausted|too many requests|429|529/i.test(message)) return "limit";
	return "other";
}

/** The arguments of one read-only print-mode call; `-p=` comes last and carries the prompt. Exported for tests. */
export function agyArgs(prompt: string): string[] {
	return [
		"--output-format",
		"json",
		"--disable-slash-commands",
		"--settings",
		JSON.stringify({ permissions: { deny: [...AGY_DENY_RULES] } }),
		...(process.env.LEARNBOX_AGY_MODEL ? ["--model", process.env.LEARNBOX_AGY_MODEL] : []),
		`-p=${prompt}`,
	];
}

/** Parse `agy --output-format json` output into `AskClaudeResult`. Exported for tests. */
export function parseAgyResult(stdout: string): AskClaudeResult {
	const out = stdout.trim();
	if (isAgyAuthPrompt(out)) {
		throw new ClaudeAskError("The Antigravity CLI (agy) is not signed in.", "auth");
	}
	let data: Record<string, unknown>;
	try {
		data = JSON.parse(out) as Record<string, unknown>;
	} catch {
		return { text: out, costUsd: 0, durationMs: 0 };
	}
	// agy: { status: "SUCCESS" | "ERROR", response, error?, duration_seconds, usage } (the Claude envelope's `result` / `is_error` are read too)
	if (data.is_error === true || data.error || (typeof data.status === "string" && data.status.toUpperCase() === "ERROR")) {
		const errObj = typeof data.error === "object" && data.error !== null ? (data.error as Record<string, unknown>) : undefined;
		const message =
			typeof data.result === "string"
				? data.result
				: typeof data.error === "string"
					? data.error
					: typeof errObj?.message === "string"
						? errObj.message
						: "the agy CLI reported an error";
		throw new ClaudeAskError(`Antigravity CLI error: ${message.slice(0, 400)}`, classifyAgyError(message));
	}
	const text =
		typeof data.response === "string"
			? data.response
			: typeof data.result === "string"
				? data.result
				: typeof data.text === "string"
					? data.text
					: "";
	if (!text.trim()) {
		throw new ClaudeAskError("The Antigravity CLI (agy) returned an empty response.", "other");
	}
	return {
		text,
		costUsd: typeof data.total_cost_usd === "number" ? data.total_cost_usd : 0,
		durationMs:
			typeof data.duration_ms === "number"
				? data.duration_ms
				: typeof data.duration_seconds === "number"
					? Math.round(data.duration_seconds * 1000)
					: 0,
	};
}

export const askAgy: AskClaude = async (request) => {
	const binary = resolveAgyBinary();
	if (!binary) throw new ClaudeAskError("The Antigravity CLI (agy) was not found.", "missing");
	if (request.signal?.aborted) throw new ClaudeAskError("Cancelled.", "aborted");

	const prompt = request.system.trim() ? `<system>\n${request.system}\n</system>\n\n${request.prompt}` : request.prompt;
	if (Buffer.byteLength(prompt) > AGY_MAX_PROMPT_BYTES) {
		throw new ClaudeAskError("The request is too large for the Antigravity CLI (agy).", "other");
	}

	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: [path.dirname(binary), process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
			.filter(Boolean)
			.join(path.delimiter),
	};

	return await new Promise<AskClaudeResult>((resolve, reject) => {
		const child = spawn(/*turbopackIgnore: true*/ binary, agyArgs(prompt), {
			cwd: request.cwd,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		let err = "";
		let settled = false;
		const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			request.signal?.removeEventListener("abort", onAbort);
			fn();
		};
		const onAbort = () => {
			child.kill("SIGTERM");
			finish(() => reject(new ClaudeAskError("Cancelled.", "aborted")));
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(() =>
				reject(new ClaudeAskError(`The Antigravity CLI (agy) did not answer within ${Math.round(timeoutMs / 60_000)} minutes.`)),
			);
		}, timeoutMs);
		request.signal?.addEventListener("abort", onAbort, { once: true });

		const checkAuthHang = (chunk: string) => {
			if (isAgyAuthPrompt(chunk)) {
				child.kill("SIGTERM");
				finish(() => reject(new ClaudeAskError("The Antigravity CLI (agy) is not signed in.", "auth")));
			}
		};

		child.stdout.on("data", (d) => {
			const s = String(d);
			out += s;
			checkAuthHang(out);
		});
		child.stderr.on("data", (d) => {
			const s = String(d);
			err += s;
			checkAuthHang(err);
		});
		child.on("error", (e) =>
			finish(() => {
				const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
				reject(
					new ClaudeAskError(
						missing ? "The Antigravity CLI (agy) was not found." : e.message,
						missing ? "missing" : "other",
					),
				);
			}),
		);
		child.on("close", (code) =>
			finish(() => {
				if (out.trim()) {
					try {
						resolve(parseAgyResult(out));
					} catch (e) {
						reject(e);
					}
					return;
				}
				const detail = err.trim().slice(0, 500) || `The Antigravity CLI (agy) exited with code ${code} and no output.`;
				reject(new ClaudeAskError(detail, classifyAgyError(detail)));
			}),
		);
	});
};

/** Try `agy` first, falling back to `askClaude` on any failure but an abort, and when the answer is not JSON. */
export const askAgyThenClaude: AskClaude = async (request) => {
	if (agyEnabled()) {
		try {
			const answer = await askAgy(request);
			parseModelJson(answer.text); // every Create job wants a JSON object; anything else is Claude's job
			return answer;
		} catch (err) {
			if ((err instanceof ClaudeAskError && err.kind === "aborted") || request.signal?.aborted) {
				throw err;
			}
		}
	}
	return await askClaude(request);
};
