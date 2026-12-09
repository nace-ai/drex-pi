// Pure Drex client: no Pi imports, so tests run without the agent.

export type Question =
	| { type: "noul"; instructions: string }
	| { type: "choice"; instructions: string; criteria: Record<string, string> }
	| { type: "score"; instructions: string; criteria: string[] };

export interface DecideInput {
	state: string;
	questions: Record<string, Question>;
	model?: string;
}

export interface DrexConfig {
	apiKey?: string;
	baseUrl: string;
	model: string;
}

export type DecideResult =
	| { ok: true; response: DrexResponse; text: string; summary: string }
	| { ok: false; error: string };

export interface DrexResponse {
	model?: string;
	answers: Record<string, Answer>;
	usage?: unknown;
	[key: string]: unknown;
}

interface Answer {
	type: "noul" | "choice" | "score";
	noul?: number;
	choice?: string;
	score?: number;
	legend?: string[];
	confidence?: number;
	probabilities?: Record<string, number>;
}

export const CLIENT = "drex-pi/0.1.0";
const TIMEOUT_MS = 60_000;
const MAX_RETRIES = 2;

export function configFromEnv(env: Record<string, string | undefined>): DrexConfig {
	return {
		apiKey: env.DREX_API_KEY || undefined,
		baseUrl: (env.DREX_BASE_URL || "https://console.nace.ai").replace(/\/+$/, ""),
		model: env.DREX_MODEL || "drex-latest",
	};
}

/** Returns an error message naming the bad path, or undefined when the input is well formed. */
export function validate(input: unknown): string | undefined {
	const i = input as Partial<DecideInput> | null;
	if (!i || typeof i.state !== "string" || i.state.trim() === "") return "state: must be a non-empty string";
	const qs = i.questions;
	if (!qs || typeof qs !== "object" || Array.isArray(qs) || Object.keys(qs).length === 0) {
		return "questions: must contain at least one question";
	}
	for (const [id, q] of Object.entries(qs) as [string, Record<string, unknown>][]) {
		if (!q || typeof q !== "object") return `questions.${id}: must be an object`;
		if (typeof q.instructions !== "string" || q.instructions.trim() === "") {
			return `questions.${id}.instructions: must be a non-empty string`;
		}
		if (q.type === "noul") continue;
		if (q.type === "choice") {
			const c = q.criteria;
			if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length === 0) {
				return `questions.${id}.criteria: must be an object with options`;
			}
			continue;
		}
		if (q.type === "score") {
			if (!Array.isArray(q.criteria) || q.criteria.length === 0) {
				return `questions.${id}.criteria: must be a non-empty array of levels`;
			}
			continue;
		}
		return `questions.${id}.type: must be "noul", "choice" or "score"`;
	}
	return undefined;
}

const pct = (n: number) => n.toFixed(3);

export function summarize(res: DrexResponse): string {
	return Object.entries(res.answers ?? {})
		.map(([id, a]) => {
			if (a.type === "noul") return `${id}: noul ${pct(a.noul ?? NaN)}`;
			if (a.type === "choice") return `${id}: choice ${a.choice} (${pct(a.confidence ?? NaN)})`;
			const level = a.legend?.[Math.round(a.score ?? 0)];
			return `${id}: score ${pct(a.score ?? NaN)}${level ? ` (${level})` : ""}`;
		})
		.join(" | ");
}

const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const t = setTimeout(resolve, ms);
		signal?.addEventListener("abort", () => (clearTimeout(t), reject(new Error("cancelled"))), { once: true });
	});

export async function decide(
	input: DecideInput,
	cfg: DrexConfig,
	signal?: AbortSignal,
	opts: { fetchImpl?: typeof fetch; backoffMs?: number[] } = {},
): Promise<DecideResult> {
	const bad = validate(input);
	if (bad) return { ok: false, error: `Invalid drex_decide input. ${bad}` };
	if (!cfg.apiKey) return { ok: false, error: "DREX_API_KEY is not set. Set it in the environment that starts the agent." };

	const doFetch = opts.fetchImpl ?? fetch;
	const backoff = opts.backoffMs ?? [1000, 2000];
	const body = JSON.stringify({ model: input.model || cfg.model, state: input.state, questions: input.questions });
	const url = `${cfg.baseUrl}/v1/systemone`;
	let lastError = "";

	for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
		if (signal?.aborted) return { ok: false, error: "Cancelled" };
		const timeout = AbortSignal.timeout(TIMEOUT_MS);
		const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
		let retryAfterMs: number | undefined;
		try {
			const res = await doFetch(url, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${cfg.apiKey}`,
					"Content-Type": "application/json",
					"User-Agent": CLIENT,
					"X-Nace-Client": CLIENT,
				},
				body,
				signal: combined,
			});
			const raw = await res.text();
			if (res.ok) {
				let parsed: DrexResponse;
				try {
					parsed = JSON.parse(raw) as DrexResponse;
				} catch {
					return { ok: false, error: "Drex returned a response that is not JSON." };
				}
				return { ok: true, response: parsed, text: JSON.stringify(parsed, null, 2), summary: summarize(parsed) };
			}
			if (res.status === 401) return { ok: false, error: "Drex rejected the API key (HTTP 401)." };
			const message = (() => {
				try {
					return (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? raw.slice(0, 300);
				} catch {
					return raw.slice(0, 300);
				}
			})();
			if (res.status === 422 || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
				return { ok: false, error: `Drex rejected the request (HTTP ${res.status}): ${message}` };
			}
			lastError = `Drex returned HTTP ${res.status}: ${message}`;
			if (res.status === 429) {
				const ra = Number(res.headers.get("retry-after"));
				if (Number.isFinite(ra) && ra > 0) retryAfterMs = Math.min(ra * 1000, 30_000);
			}
		} catch (e) {
			if (signal?.aborted) return { ok: false, error: "Cancelled" };
			lastError = timeout.aborted ? `Drex did not answer within ${TIMEOUT_MS / 1000} s.` : `Network error: ${(e as Error).message}`;
		}
		if (attempt < MAX_RETRIES) {
			try {
				await sleep(retryAfterMs ?? backoff[attempt] ?? 2000, signal);
			} catch {
				return { ok: false, error: "Cancelled" };
			}
		}
	}
	return { ok: false, error: `${lastError} Gave up after ${MAX_RETRIES + 1} attempts.` };
}
