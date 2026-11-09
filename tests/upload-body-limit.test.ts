/** Regression: Next buffered only the first 10 MB of an /api request body, so a lecture PDF
 * over 10 MB reached the library route as an unreadable form ("no files"). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import nextConfig from "../next.config.ts";
import { MAX_LECTURE_BYTES } from "../src/core/contracts/library.ts";

const MB = 1024 * 1024;

describe("API request body ceiling (proxy.ts buffering)", () => {
	it("is set explicitly, in a form Next accepts", () => {
		const limit = nextConfig.experimental?.proxyClientMaxBodySize;
		assert.ok(limit !== undefined, "without it Next silently truncates every upload at 10 MB");
		assert.match(String(limit), /^\d+(b|kb|mb|gb)$/i);
	});

	it("lets a whole upload of several maximum-size lectures through", () => {
		const limit = String(nextConfig.experimental?.proxyClientMaxBodySize).toLowerCase();
		const bytes = Number.parseInt(limit, 10) * ({ b: 1, kb: 1024, mb: MB, gb: 1024 * MB } as Record<string, number>)[limit.replace(/^\d+/, "")]!;
		// The dialog sends every chosen PDF in one request; each may be up to the library's own limit.
		assert.ok(bytes >= 4 * MAX_LECTURE_BYTES, `${bytes} bytes is too small for 4 x ${MAX_LECTURE_BYTES}`);
		assert.ok(bytes > 10 * MB, "must be above Next's 10 MB default");
	});
});
