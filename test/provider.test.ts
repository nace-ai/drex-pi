import { afterEach, expect, test } from "bun:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { CLIENT } from "../drex-client";
import { naceProvider } from "../provider";

const saved = { ...process.env };
afterEach(() => {
	process.env = { ...saved };
});

// A 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

function models() {
	const m = createModels();
	m.setProvider(naceProvider());
	const model = m.getModelOfType("classifier", "nace", "drex-latest");
	if (!model) throw new Error("nace/drex-latest is not registered");
	return { m, model };
}

function stub(answers: unknown) {
	const seen: { path: string; headers: Record<string, string | null>; body: Record<string, unknown> }[] = [];
	const server = Bun.serve({
		port: 0,
		async fetch(req) {
			const h = (n: string) => req.headers.get(n);
			seen.push({
				path: new URL(req.url).pathname,
				headers: { auth: h("authorization"), client: h("x-nace-client"), ua: h("user-agent"), optIn: h("typesafe-danger-zone-images") },
				body: (await req.json()) as Record<string, unknown>,
			});
			return Response.json({ model: "drex-max-v2", answers, usage: { input_tokens: 1_000_000, output_tokens: 2 } });
		},
	});
	process.env.DREX_API_KEY = "test-key";
	process.env.DREX_BASE_URL = `http://127.0.0.1:${server.port}`;
	return { seen, server };
}

test("nace/drex-latest is a text and image classifier", () => {
	const { model } = models();
	expect(model.input).toEqual(["text", "image"]);
	expect(model.api).toBe("typesafe-system-one");
	expect(model.inputLimits?.maxRequestBytes).toBe(4 * 1024 * 1024);
	expect(model.inputLimits?.images?.maxPerRequest).toBe(8);
});

test("classify posts to DREX_BASE_URL/v1/systemone with the key and X-Nace-Client, and reads the answers", async () => {
	const { seen, server } = stub({ urgent: { type: "noul", noul: 0.9 } });
	try {
		const { m, model } = models();
		const out = await m.classify(model, {
			state: { message: "payouts failing for 3 days" },
			questions: { urgent: { type: "bool", instructions: "Is it urgent?" } },
		});
		expect(out.errorMessage).toBeUndefined();
		expect(out.answers).toEqual({ urgent: { type: "bool", probability: 0.9 } });
		expect(out.usage?.cost.total).toBeCloseTo(0.04);
		expect(seen[0].path).toBe("/v1/systemone");
		expect(seen[0].headers).toEqual({ auth: "Bearer test-key", client: CLIENT, ua: CLIENT, optIn: null });
		expect(seen[0].body.model).toBe("drex-latest");
		expect(seen[0].body.questions).toEqual({ urgent: { type: "noul", instructions: "Is it urgent?" } });
	} finally {
		server.stop(true);
	}
});

test("images go as base64 assets named in the state", async () => {
	const { seen, server } = stub({ receipt: { type: "noul", noul: 0.2 } });
	try {
		const { m, model } = models();
		const out = await m.classify(model, {
			state: { note: "see the image" },
			images: [{ type: "image", data: PNG, mimeType: "image/png" }],
			questions: { receipt: { type: "bool", instructions: "Is <image-1> a receipt?" } },
		});
		expect(out.errorMessage).toBeUndefined();
		expect(seen[0].body.assets).toEqual({ "<image-1>": { type: "image", format: "png", data_base64: PNG } });
		expect(seen[0].body.state).toEqual(["<image-1>", { note: "see the image" }]);
	} finally {
		server.stop(true);
	}
});

test("without DREX_API_KEY the provider is not configured", async () => {
	delete process.env.DREX_API_KEY;
	const { m } = models();
	expect(await m.getAvailableOfType("classifier", "nace")).toEqual([]);
});
