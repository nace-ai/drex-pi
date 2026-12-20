import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Value } from "typebox/value";
import { CLIENT } from "../drex-client";
import drexDecide, { Params } from "../index";

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));

// The slice of ExtensionAPI the extension uses: it registers one tool and one provider.
type Tool = {
	name: string;
	parameters: unknown;
	execute: (id: string, params: unknown, signal?: AbortSignal) => Promise<{
		content: { type: string; text: string }[];
		details: unknown;
		isError?: boolean;
	}>;
};
function register() {
	const tools: Tool[] = [];
	const providers: { id: string }[] = [];
	drexDecide({ registerTool: (t: Tool) => tools.push(t), registerProvider: (p: { id: string }) => providers.push(p) } as never);
	return { tools, providers };
}
function load(): Tool {
	const { tools } = register();
	expect(tools.length).toBe(1);
	return tools[0];
}

const saved = { ...process.env };
afterEach(() => {
	process.env = { ...saved };
});

describe("registration", () => {
	test("registers drex_decide with the TypeBox schema", () => {
		const tool = load();
		expect(tool.name).toBe("drex_decide");
		expect(tool.parameters).toBe(Params);
	});

	test("registers the nace classifier provider", () => {
		expect(register().providers.map((p) => p.id)).toEqual(["nace"]);
	});

	test("the schema accepts every shared fixture request", () => {
		for (const name of ["noul", "choice", "score", "mixed"]) {
			expect(Value.Check(Params, fx(`${name}.request.json`))).toBe(true);
		}
	});

	test("the schema rejects a choice criteria array and an unknown type", () => {
		const bad = [
			{ state: "x", questions: { a: { type: "choice", instructions: "q", criteria: ["a"] } } },
			{ state: "x", questions: { a: { type: "rank", instructions: "q" } } },
		];
		for (const input of bad) expect(Value.Check(Params, input)).toBe(false);
	});
});

describe("execute", () => {
	test("returns an error result, without throwing, when DREX_API_KEY is missing", async () => {
		delete process.env.DREX_API_KEY;
		const out = await load().execute("t1", fx("noul.request.json"));
		expect(out.isError).toBe(true);
		expect(out.content[0].text).toContain("DREX_API_KEY");
	});

	test("sends the call to DREX_BASE_URL and returns the summary, the JSON and details", async () => {
		const res = fx("mixed.response.json");
		const seen: { path: string; client: string | null; auth: string | null }[] = [];
		const server = Bun.serve({
			port: 0,
			fetch(req) {
				seen.push({
					path: new URL(req.url).pathname,
					client: req.headers.get("x-nace-client"),
					auth: req.headers.get("authorization"),
				});
				return Response.json(res);
			},
		});
		try {
			process.env.DREX_API_KEY = "test-key";
			process.env.DREX_BASE_URL = `http://127.0.0.1:${server.port}`;
			const out = await load().execute("t1", fx("mixed.request.json"));
			expect(out.isError).toBeUndefined();
			expect(out.content[0].text.split("\n")[0]).toBe(
				"is_urgent: noul 0.977 | route: choice billing (0.958) | severity: score 2.125 (high)",
			);
			expect(JSON.parse(out.content[0].text.split("\n").slice(1).join("\n"))).toEqual(res);
			expect(out.details).toEqual(res);
			expect(seen).toEqual([{ path: "/v1/systemone", client: CLIENT, auth: "Bearer test-key" }]);
		} finally {
			server.stop(true);
		}
	});
});
