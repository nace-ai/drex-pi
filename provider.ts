// Drex as a pi classifier, `nace/drex-latest`, for anything that takes a classifier by provider/id.
import { envApiKeyAuth, type ClassifierModel, type Provider } from "@earendil-works/pi-ai";
import { createProvider } from "@earendil-works/pi-ai/models";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { CLIENT } from "./drex-client";

const DEFAULT_BASE_URL = "https://console.nace.ai";
const v1 = (base: string) => `${base.replace(/\/+$/, "")}/v1/`;

export const DREX_MODEL: ClassifierModel<"typesafe-system-one"> = {
	type: "classifier",
	id: "drex-latest",
	name: "Drex",
	api: "typesafe-system-one",
	provider: "nace",
	baseUrl: v1(DEFAULT_BASE_URL),
	input: ["text", "image"],
	// Drex bills input tokens only: https://console.nace.ai/docs/drex/reference/pricing
	cost: { input: 0.04, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 262_144,
	// Drex refuses a request body over 4 MiB, images inline, and scales each image to the area of 1280 x 1280: https://console.nace.ai/docs/drex/guides/drex-max#image-limits
	inputLimits: {
		maxRequestBytes: 4 * 1024 * 1024,
		images: { maxPerRequest: 8, resize: { maxWidth: 1280, maxHeight: 1280, maxBytes: 3 * 1024 * 1024, jpegQuality: 80 } },
	},
	headers: { "User-Agent": CLIENT, "X-Nace-Client": CLIENT },
	// Drex reads images in TypeSafe's base64 `assets` form and needs no opt-in header.
	compat: { imageInput: "assets", sendImageOptInHeader: false },
};

const key = envApiKeyAuth("Nace API key", ["DREX_API_KEY"]);

export function naceProvider(): Provider {
	// Drex serves the System One protocol at /v1/systemone, so TypeSafe's client in pi-ai makes the request.
	const systemOne = builtinProviders().find((p) => p.id === "typesafe");
	if (!systemOne?.classify) throw new Error("this pi has no System One client");
	const classify = systemOne.classify;
	return createProvider({
		id: "nace",
		name: "Nace",
		auth: {
			apiKey: {
				...key,
				resolve: async (input) => {
					const found = await key.resolve(input);
					const base = await input.ctx.env("DREX_BASE_URL");
					return found && base ? { ...found, auth: { ...found.auth, baseUrl: v1(base) } } : found;
				},
			},
		},
		models: [DREX_MODEL],
		classifiers: { "typesafe-system-one": { classify: (model, context, options) => classify(model, context, options) } },
	});
}
