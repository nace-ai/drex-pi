// Live check: sends each shared fixture to Drex through the extension's client and prints latency.
// Usage: DREX_API_KEY=... bun live-check.ts
import { readFileSync } from "node:fs";
import { configFromEnv, decide } from "./drex-client";

for (const name of ["noul", "choice", "score", "mixed"]) {
	const req = JSON.parse(readFileSync(new URL(`./test/fixtures/${name}.request.json`, import.meta.url), "utf8"));
	const t0 = performance.now();
	const out = await decide(req, configFromEnv(process.env));
	const ms = Math.round(performance.now() - t0);
	console.log(`${name.padEnd(7)} ${out.ok ? "ok " : "ERR"} ${String(ms).padStart(5)} ms  ${out.ok ? out.summary : out.error}`);
}
