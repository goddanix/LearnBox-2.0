/** Phone access, the pure rules (Slice 10a): what the gateway lets through, pairing codes, Tailscale status, stored records. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_MOBILE_CONFIG,
	cleanDevice,
	cleanDeviceName,
	cleanMobileConfig,
	deviceSummaries,
	formatPairingCode,
	mobileRoute,
	normalizePairingCode,
	parseTailscaleStatus,
	serveForwardsTo,
	serveStatus,
	servedHosts,
	tailscaleUrl,
} from "../src/core/mobile.ts";
import { DEVICE_NAME_MAX, MOBILE_DEFAULT_PORT } from "../src/core/contracts.ts";

const HASH = "a".repeat(64);

describe("the stored config", () => {
	it("falls back to 'off, default port' for anything that is not a config", () => {
		for (const junk of [undefined, null, 7, "x", [], {}]) assert.deepEqual(cleanMobileConfig(junk), DEFAULT_MOBILE_CONFIG);
		assert.equal(DEFAULT_MOBILE_CONFIG.enabled, false);
	});
	it("keeps a good port and switch, and only a real true switches access on", () => {
		assert.deepEqual(cleanMobileConfig({ enabled: true, port: 50000 }), { v: 1, enabled: true, port: 50000 });
		assert.equal(cleanMobileConfig({ enabled: "yes" }).enabled, false);
		for (const port of [80, 1023, 65536, 1.5, "47831", NaN]) assert.equal(cleanMobileConfig({ port }).port, MOBILE_DEFAULT_PORT);
	});
});

describe("device names and records", () => {
	it("cleans a typed name: one line, trimmed, capped, never blank", () => {
		assert.equal(cleanDeviceName("  Daniel's   iPhone \n"), "Daniel's iPhone");
		assert.equal(cleanDeviceName("a\u0000b\tc"), "a b c");
		assert.equal(cleanDeviceName(""), "iPhone");
		assert.equal(cleanDeviceName(42), "iPhone");
		assert.equal(cleanDeviceName("x".repeat(100)).length, DEVICE_NAME_MAX);
	});
	it("reads a stored device back, and drops what is not one", () => {
		const ok = { id: "dev_1", name: "Phone", tokenHash: HASH, createdAt: "2026-11-05T10:00:00.000Z", lastSeenAt: "2026-11-05T11:00:00.000Z", revokedAt: "2026-11-05T12:00:00.000Z" };
		assert.deepEqual(cleanDevice(ok), ok);
		assert.deepEqual(cleanDevice({ ...ok, lastSeenAt: undefined, revokedAt: 3 }), { id: "dev_1", name: "Phone", tokenHash: HASH, createdAt: ok.createdAt });
		for (const bad of [null, "x", { ...ok, id: "" }, { ...ok, tokenHash: "short" }, { ...ok, tokenHash: "G".repeat(64) }, { ...ok, createdAt: "nope" }]) assert.equal(cleanDevice(bad), null);
	});
	it("lists devices newest first and never shows the key hash", () => {
		const list = deviceSummaries([
			{ id: "old", name: "A", tokenHash: HASH, createdAt: "2026-11-01T00:00:00.000Z", revokedAt: "2026-11-02T00:00:00.000Z" },
			{ id: "new", name: "B", tokenHash: HASH, createdAt: "2026-11-05T00:00:00.000Z", lastSeenAt: "2026-11-05T01:00:00.000Z" },
		]);
		assert.deepEqual(list.map((d) => [d.id, d.revoked]), [["new", false], ["old", true]]);
		assert.ok(list.every((d) => !("tokenHash" in d)));
		assert.equal(list[0]!.lastSeenAt, "2026-11-05T01:00:00.000Z");
	});
});

describe("pairing codes", () => {
	it("reads what was typed: case, dashes and spaces do not matter", () => {
		assert.equal(normalizePairingCode("abcd-2345"), "ABCD2345");
		assert.equal(normalizePairingCode(" ab cd 2345 "), "ABCD2345");
		assert.equal(formatPairingCode("ABCD2345"), "ABCD-2345");
	});
	it("refuses what cannot be a code: wrong length, the letters and digits the alphabet leaves out", () => {
		for (const bad of ["", "ABCD234", "ABCD23456", "ABCD-234O", "ABCD-2341", "ABCD-2340", "ABCD-234I", 5, null, undefined]) assert.equal(normalizePairingCode(bad), null, String(bad));
	});
});

describe("Tailscale status", () => {
	it("reads a running node with HTTPS ready", () => {
		assert.deepEqual(parseTailscaleStatus({ BackendState: "Running", Self: { DNSName: "mac.tail1234.ts.net." }, CertDomains: ["mac.tail1234.ts.net"] }), {
			state: "running",
			host: "mac.tail1234.ts.net",
			httpsReady: true,
		});
	});
	it("says HTTPS is not ready when the tailnet issues no certificate for this host", () => {
		assert.equal(parseTailscaleStatus({ BackendState: "Running", Self: { DNSName: "mac.t.ts.net." }, CertDomains: null }).httpsReady, false);
		assert.equal(parseTailscaleStatus({ BackendState: "Running", Self: { DNSName: "mac.t.ts.net." }, CertDomains: ["other.t.ts.net"] }).httpsReady, false);
	});
	it("maps the other backend states and shrugs at garbage", () => {
		assert.equal(parseTailscaleStatus({ BackendState: "NeedsLogin", Self: { DNSName: "" } }).state, "needs-login");
		assert.equal(parseTailscaleStatus({ BackendState: "NeedsMachineAuth" }).state, "needs-login");
		assert.equal(parseTailscaleStatus({ BackendState: "Stopped" }).state, "stopped");
		assert.deepEqual(parseTailscaleStatus({ BackendState: "Starting" }), { state: "unknown", httpsReady: false });
		for (const junk of [null, undefined, "x", 3, []]) assert.deepEqual(parseTailscaleStatus(junk), { state: "unknown", httpsReady: false });
	});
	it("builds the address the phone opens", () => assert.equal(tailscaleUrl("mac.t.ts.net"), "https://mac.t.ts.net"));
	it("recognises a Serve config that forwards to our port, however it is spelled", () => {
		const serve = (proxy: string) => ({ TCP: { "443": { HTTPS: true } }, Web: { "mac.t.ts.net:443": { Handlers: { "/": { Proxy: proxy } } } } });
		assert.equal(serveForwardsTo(serve("http://127.0.0.1:47831"), 47831), true);
		assert.equal(serveForwardsTo(serve("http://localhost:47831/"), 47831), true);
		assert.equal(serveForwardsTo(serve("http://127.0.0.1:3000"), 47831), false);
		assert.equal(serveForwardsTo(serve("http://127.0.0.1:478310"), 47831), false);
		for (const junk of [null, {}, { Web: null }, { Web: { x: { Handlers: null } } }, "x"]) assert.equal(serveForwardsTo(junk, 47831), false);
	});
	it("names the hosts whose https on 443 reaches our port — an old name of the Mac included", () => {
		const handlers = (proxy: string) => ({ Handlers: { "/": { Proxy: proxy } } });
		const web = {
			"Old-Mac.t.ts.net:443": handlers("http://127.0.0.1:47831"),
			"mac.t.ts.net:443": handlers("http://localhost:47831/"),
			"other.t.ts.net:443": handlers("http://127.0.0.1:3000"),
			"mac.t.ts.net:8443": handlers("http://127.0.0.1:47831"),
			"bare.t.ts.net": handlers("http://127.0.0.1:47831"),
		};
		assert.deepEqual(servedHosts({ Web: web }, 47831), ["old-mac.t.ts.net", "mac.t.ts.net", "bare.t.ts.net"], "lower case, no port; another port or target does not count");
		assert.deepEqual(servedHosts({ Web: web }, 1234), []);
		for (const junk of [null, {}, { Web: null }, "x"]) assert.deepEqual(servedHosts(junk, 47831), []);
	});
	it("measures the share against the name the Mac has now: serving, stale (renamed since) or nothing", () => {
		assert.deepEqual(serveStatus([], "mac.t.ts.net"), { serving: false });
		assert.deepEqual(serveStatus(["mac.t.ts.net"], "mac.t.ts.net"), { serving: true });
		assert.deepEqual(serveStatus(["mac.t.ts.net"], "MAC.t.ts.net"), { serving: true }, "names compare without case");
		assert.deepEqual(serveStatus(["old.t.ts.net"], "mac.t.ts.net"), { serving: false, stale: "old.t.ts.net" });
		assert.deepEqual(serveStatus(["old.t.ts.net", "mac.t.ts.net"], "mac.t.ts.net"), { serving: true }, "the current name wins over a leftover old one");
		assert.deepEqual(serveStatus(["old.t.ts.net"], undefined), { serving: true }, "no name to compare: any share counts");
	});
});

describe("what the gateway lets through", () => {
	it("opens the app shell and its assets to anyone who reaches the gateway", () => {
		for (const [m, p] of [["GET", "/m"], ["GET", "/m/"], ["GET", "/m/pair"], ["HEAD", "/m/sw.js"], ["GET", "/sw.js"], ["HEAD", "/sw.js"], ["GET", "/m/icon-192.png"], ["GET", "/_next/static/chunks/a.js"], ["GET", "/favicon.ico"], ["GET", "/fonts/cmunbx.ttf"], ["HEAD", "/fonts/cmunbx.ttf"]] as const) {
			assert.equal(mobileRoute(m, p), "public", `${m} ${p}`);
		}
	});
	it("asks the listed API routes for a paired phone", () => {
		for (const [m, p] of [["GET", "/api/phone/deck"], ["GET", "/api/phone/deck/"], ["GET", "/api/phone/catalog"], ["GET", "/api/phone/catalog/"], ["POST", "/api/phone/sync"], ["POST", "/api/phone/sync/"], ["GET", "/api/phone/media/arm.png"], ["GET", "/api/phone/media/arm%20bone.png"]] as const) {
			assert.equal(mobileRoute(m, p), "device", `${m} ${p}`);
		}
	});
	it("opens a lesson's own addresses, for the chat id alone", () => {
		const id = "chat_mhx4k2_1a2b3c4d";
		for (const [m, p] of [
			["POST", "/api/phone/lesson"], ["POST", "/api/phone/lesson/"], ["GET", "/api/phone/lessons"],
			["GET", `/api/phone/lesson/${id}`], ["GET", `/api/phone/lesson/${id}/`], ["GET", `/api/phone/lesson/${id}/stream`], ["GET", `/api/phone/lesson/${id}/stream/`], ["GET", `/api/phone/lesson/${id}/turn`],
			["POST", `/api/phone/lesson/${id}/send`], ["POST", `/api/phone/lesson/${id}/steer`], ["POST", `/api/phone/lesson/${id}/dismiss`],
		] as const) {
			assert.equal(mobileRoute(m, p), "device", `${m} ${p}`);
		}
	});
	it("keeps the rest of the chat surface closed to the phone", () => {
		const id = "chat_mhx4k2_1a2b3c4d";
		for (const [m, p] of [
			["POST", `/api/phone/lesson/${id}`], ["PUT", `/api/phone/lesson/${id}`], ["DELETE", `/api/phone/lesson/${id}`],
			["POST", `/api/phone/lesson/${id}/stream`], ["GET", `/api/phone/lesson/${id}/send`], ["GET", `/api/phone/lesson/${id}/steer`], ["GET", `/api/phone/lesson/${id}/dismiss`],
			["GET", `/api/phone/lesson/${id}/settings`], ["POST", `/api/phone/lesson/${id}/markdown`], ["DELETE", `/api/phone/lesson/${id}/stream`],
			["GET", `/api/phone/lesson/${id}/stream/x`], ["GET", `/api/phone/lesson/${id}/stream/x/`],
			["GET", "/api/phone/lesson"], ["PUT", "/api/phone/lesson"], ["POST", "/api/phone/lessons"], ["GET", "/api/phone/lessons/x"],
			["GET", "/api/phone/lesson/%2e%2e"], ["GET", "/api/phone/lesson/a%2fb/stream"], ["GET", "/api/phone/lesson/a.b"], ["GET", "/api/phone/lesson/a b"], ["GET", `/api/phone/lesson/${"x".repeat(81)}`],
			["GET", "/api/phone/lesson//stream"], ["GET", "/api/phone/lesson/../stream"],
			["POST", "/api/chat"], ["GET", `/api/chats/${id}`], ["GET", `/api/chats/${id}/stream`], ["POST", `/api/chats/${id}/steer`], ["POST", "/api/chats"], ["GET", "/api/jobs"], ["POST", "/api/activity/abort"],
		] as const) {
			assert.equal(mobileRoute(m, p), "deny", `${m} ${p}`);
		}
	});
	it("closes everything else — settings, keys, billing, imports, chats, creation, the root", () => {
		for (const [m, p] of [
			["GET", "/"], ["GET", "/study"], ["GET", "/settings"], ["GET", "/chat/new"], ["GET", "/create"],
			["GET", "/api/settings/general"], ["PUT", "/api/settings/general"], ["GET", "/api/keys"], ["POST", "/api/keys"], ["GET", "/api/subscriptions"],
			["GET", "/api/study/anki"], ["POST", "/api/study/anki/import"], ["POST", "/api/study/courses"], ["POST", "/api/study/card"],
				["GET", "/api/study/courses"], ["GET", "/api/study/next"], ["GET", "/api/study/weak"], ["POST", "/api/study/answer"], ["POST", "/api/study/undo"],
				["GET", "/api/phone/sync"], ["POST", "/api/phone/backup"], ["POST", "/api/mobile/backup"], ["GET", "/api/mobile/backup"], ["POST", "/api/phone/sync/x"],
			["GET", "/api/chats"], ["GET", "/api/create/jobs"], ["GET", "/api/library"], ["GET", "/api/mobile"], ["POST", "/api/mobile/pair"], ["GET", "/api/events"],
			["GET", "/m-api/pair"], ["GET", "/mobile"], ["GET", "/mm"], ["GET", "/M"], ["GET", "/_next/static"], ["GET", "/_next/data/x.json"], ["GET", "/_next/image"], ["GET", "/fonts"], ["GET", "/fonts/"], ["POST", "/api/phone/deck"], ["GET", "/api/phone/deck/x"], ["POST", "/api/phone/catalog"], ["GET", "/api/phone/catalog/x"], ["GET", "/api/phone/media"], ["GET", "/api/phone/media/"], ["GET", "/api/phone/media/a/b.png"], ["POST", "/api/phone/media/a.png"], ["GET", "/api/phone/media/%2e%2e"], ["GET", "/api/phone/media/..%2fx"], ["GET", "/api/phone"], ["GET", "/fonts/a/b.ttf"], ["POST", "/fonts/cmunbx.ttf"], ["GET", "/siwc/x.js"], ["POST", "/sw.js"], ["GET", "/sw.js/x"], ["GET", "/SW.js"], ["GET", "/sw.js.map"],
		] as const) {
			assert.equal(mobileRoute(m, p), "deny", `${m} ${p}`);
		}
	});
	it("allows only the listed methods", () => {
		assert.equal(mobileRoute("POST", "/m/pair"), "deny");
		assert.equal(mobileRoute("DELETE", "/m"), "deny");
		assert.equal(mobileRoute("GET", "/api/phone/sync"), "deny");
		assert.equal(mobileRoute("POST", "/api/phone/deck"), "deny");
		assert.equal(mobileRoute("PATCH", "/api/phone/sync"), "deny");
		assert.equal(mobileRoute("PUT", "/api/phone/sync"), "deny");
		assert.equal(mobileRoute("OPTIONS", "/api/phone/deck"), "deny");
	});
	it("refuses a path that could be read two ways, instead of cleaning it up", () => {
		for (const p of [
			"/m/../api/keys", "/m/./pair", "/m/..", "/_next/static/../../api/keys", "//api/phone/deck", "/m//pair", "/api//phone/deck",
			"/m/%2e%2e/api/keys", "/m/%2E%2E/api/keys", "/m/..%2fapi", "/m%2fpair", "/api/phone%2fdeck", "/m/a%5cb", "/m\\pair", "/m/a%00b", "/m/a\u0000b", "/m/a\nb",
			"api/phone/deck", "", "*",
		]) {
			assert.equal(mobileRoute("GET", p), "deny", JSON.stringify(p));
		}
	});
});
