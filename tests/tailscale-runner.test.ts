/**
 * The Tailscale runner (Learnbox 2.0, Slice 10) with a fake command line: what it reads from `serve status`, and
 * what it makes of a failed `serve off`. Nothing here touches the real Tailscale.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTailscaleRunner, TailscaleError } from "../src/server/tailscale.ts";
import type { Exec, ExecResult } from "../src/server/tailscale.ts";

const runner = (answer: (args: readonly string[]) => ExecResult) => {
	const calls: string[][] = [];
	const exec: Exec = async (_file, args) => {
		calls.push([...args]);
		return answer(args);
	};
	return { tailscale: createTailscaleRunner({ bin: "/fake/tailscale", exec }), calls };
};
const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });

describe("servedHosts", () => {
	it("reads the names out of `serve status --json`, an old name of the Mac too", async () => {
		const status = { TCP: { "443": { HTTPS: true } }, Web: { "old-mac.t.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:47831" } } } } };
		const { tailscale, calls } = runner(() => ok(JSON.stringify(status)));
		assert.deepEqual(await tailscale.servedHosts(47831), ["old-mac.t.ts.net"]);
		assert.deepEqual(calls, [["serve", "status", "--json"]]);
	});

	it("is empty when nothing is shared, the answer is no JSON, or there is no Tailscale", async () => {
		assert.deepEqual(await runner(() => ok("{}")).tailscale.servedHosts(47831), []);
		assert.deepEqual(await runner(() => ok("not json")).tailscale.servedHosts(47831), []);
		assert.deepEqual(await createTailscaleRunner({ bin: null }).servedHosts(47831), []);
	});
});

describe("stopServing", () => {
	it("runs `serve --https=443 off`", async () => {
		const { tailscale, calls } = runner(() => ok(""));
		await tailscale.stopServing();
		assert.deepEqual(calls, [["serve", "--https=443", "off"]]);
	});

	it("takes “handler does not exist” as already off — an entry for an old name is not under the current one", async () => {
		const { tailscale } = runner(() => ({ code: 1, stdout: "", stderr: "error: failed to remove web serve: handler does not exist\n" }));
		await assert.doesNotReject(tailscale.stopServing());
	});

	it("still fails on any other error, with the reason", async () => {
		const { tailscale } = runner(() => ({ code: 1, stdout: "", stderr: "permission denied\n" }));
		await assert.rejects(tailscale.stopServing(), (e: unknown) => e instanceof TailscaleError && /could not stop sharing: permission denied/.test(e.message));
	});
});
