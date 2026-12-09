import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CLIENT, decide, summarize, validate, type DrexConfig } from "../drex-client";

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const cfg: DrexConfig = { apiKey: "test-key", baseUrl: "http://stub", model: "drex-latest" };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers });

function stub(responses: Response[]) {
	const calls: { url: string; init: RequestInit }[] = [];
	const impl = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		const r = responses.shift();
		if (!r) throw new Error("no more stub responses");
		return r;
	}) as unknown as typeof fetch;
	return { impl, calls };
}

describe("fixtures pass through unchanged", () => {
	for (const name of ["noul", "choice", "score", "mixed"]) {
		test(name, async () => {
			const req = fx(`${name}.request.json`);
			const res = fx(`${name}.response.json`);
			const s = stub([json(res)]);
			const out = await decide(req, cfg, undefined, { fetchImpl: s.impl, backoffMs: [0, 0] });
			expect(out.ok).toBe(true);
			if (out.ok) {
				expect(out.response).toEqual(res);
				expect(JSON.parse(out.text)).toEqual(res);
			}
			expect(s.calls[0].url).toBe("http://stub/v1/systemone");
			const sent = JSON.parse(String(s.calls[0].init.body));
			expect(sent.questions).toEqual(req.questions);
			expect((s.calls[0].init.headers as Record<string, string>)["X-Nace-Client"]).toBe("drex-pi/0.1.0");
		});
	}
	test("summary of mixed", () => {
		expect(summarize(fx("mixed.response.json"))).toBe(
			"is_urgent: noul 0.977 | route: choice billing (0.958) | severity: score 2.125 (high)",
		);
	});
});

describe("local validation, no network call", () => {
	const bad: [string, unknown][] = [
		["empty state", { state: "", questions: { a: { type: "noul", instructions: "q" } } }],
		["no questions", { state: "x", questions: {} }],
		["choice without criteria", { state: "x", questions: { a: { type: "choice", instructions: "q" } } }],
		["choice with empty criteria", { state: "x", questions: { a: { type: "choice", instructions: "q", criteria: {} } } }],
		["score with object criteria", { state: "x", questions: { a: { type: "score", instructions: "q", criteria: { a: "b" } } } }],
		["unknown type", { state: "x", questions: { a: { type: "rank", instructions: "q" } } }],
		["missing instructions", { state: "x", questions: { a: { type: "noul" } } }],
	];
	for (const [name, input] of bad) {
		test(name, async () => {
			expect(validate(input)).toBeString();
			const s = stub([]);
			const out = await decide(input as never, cfg, undefined, { fetchImpl: s.impl });
			expect(out.ok).toBe(false);
			expect(s.calls.length).toBe(0);
		});
	}
	test("error names the path", () => {
		expect(validate({ state: "x", questions: { a: { type: "choice", instructions: "q" } } })).toContain("questions.a.criteria");
	});
});

describe("failure handling", () => {
	const req = fx("noul.request.json");
	test("missing key, no call, key not echoed", async () => {
		const s = stub([]);
		const out = await decide(req, { ...cfg, apiKey: undefined }, undefined, { fetchImpl: s.impl });
		expect(out).toEqual({ ok: false, error: expect.stringContaining("DREX_API_KEY") });
		expect(s.calls.length).toBe(0);
	});
	test("401 does not retry and never echoes the key", async () => {
		const s = stub([json({ error: { type: "authentication_error", message: "bad" } }, 401)]);
		const out = await decide(req, cfg, undefined, { fetchImpl: s.impl, backoffMs: [0, 0] });
		expect(out.ok).toBe(false);
		expect(s.calls.length).toBe(1);
		if (!out.ok) expect(out.error).not.toContain("test-key");
	});
	test("422 passes the API message through, no retry", async () => {
		const s = stub([json({ error: { message: 'model: unknown model "nope"' } }, 422)]);
		const out = await decide(req, cfg, undefined, { fetchImpl: s.impl, backoffMs: [0, 0] });
		expect(out).toEqual({ ok: false, error: expect.stringContaining('unknown model "nope"') });
		expect(s.calls.length).toBe(1);
	});
	test("503 then success", async () => {
		const s = stub([json({ error: { message: "down" } }, 503), json(fx("noul.response.json"))]);
		const out = await decide(req, cfg, undefined, { fetchImpl: s.impl, backoffMs: [0, 0] });
		expect(out.ok).toBe(true);
		expect(s.calls.length).toBe(2);
	});
	test("429 honours Retry-After then gives up after 3 attempts", async () => {
		const s = stub([1, 2, 3].map(() => json({ error: { message: "slow" } }, 429, { "retry-after": "0" })));
		const out = await decide(req, cfg, undefined, { fetchImpl: s.impl, backoffMs: [0, 0] });
		expect(out).toEqual({ ok: false, error: expect.stringContaining("Gave up after 3 attempts") });
		expect(s.calls.length).toBe(3);
	});
	test("network error retries then reports", async () => {
		let n = 0;
		const impl = (async () => {
			n++;
			throw new Error("ECONNRESET");
		}) as unknown as typeof fetch;
		const out = await decide(req, cfg, undefined, { fetchImpl: impl, backoffMs: [0, 0] });
		expect(out).toEqual({ ok: false, error: expect.stringContaining("ECONNRESET") });
		expect(n).toBe(3);
	});
	test("cancellation aborts the in-flight request", async () => {
		const ac = new AbortController();
		let sawAbort = false;
		const impl = ((_u: string, init: RequestInit) =>
			new Promise((_res, rej) => {
				init.signal!.addEventListener("abort", () => {
					sawAbort = true;
					rej(new Error("aborted"));
				});
			})) as unknown as typeof fetch;
		const p = decide(req, cfg, ac.signal, { fetchImpl: impl });
		setTimeout(() => ac.abort(), 20);
		expect(await p).toEqual({ ok: false, error: "Cancelled" });
		expect(sawAbort).toBe(true);
	});
});

test("X-Nace-Client names this package, without its scope, and its version", () => {
	// Drex reads X-Nace-Client as name/version and cuts at the first slash, so the scope stays out.
	const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	expect(CLIENT).toBe(`${pkg.name.replace(/^@nace-ai\//, "")}/${pkg.version}`);
});
