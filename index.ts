import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { configFromEnv, decide, type DecideInput, type DrexResponse } from "./drex-client";
import { naceProvider } from "./provider";

/** The tool's `details`: the full Drex response, or the error message. */
type Details = DrexResponse | { error: string };

const DESCRIPTION = `Ask Drex, a decision model, typed questions about a piece of state and get calibrated probabilities back.
Use it when the next step depends on a judgment call: is this urgent, which option fits, how severe is it.
Question types:
- noul: a yes/no question. Returns the probability of yes.
- choice: pick one option. criteria is an object of option name to what it means. Returns the chosen option and a probability for each.
- score: rate on ordered levels. criteria is an array of level names, lowest first. Returns an expected level and a probability for each level.
Several questions about the same state go in one call. Read the probabilities, then act on them.`;

const instructions = Type.String({ description: "The question to ask about the state." });

const Question = Type.Union([
	Type.Object({ type: Type.Literal("noul"), instructions }),
	Type.Object({
		type: Type.Literal("choice"),
		instructions,
		criteria: Type.Record(Type.String(), Type.String(), { description: "Option name to what that option means." }),
	}),
	Type.Object({
		type: Type.Literal("score"),
		instructions,
		criteria: Type.Array(Type.String(), { description: "Ordered level names, lowest first." }),
	}),
]);

export const Params = Type.Object({
	state: Type.String({ description: "What to decide about: the situation, message, log or text." }),
	questions: Type.Record(Type.String(), Question, { description: "Question id to question. At least one." }),
	model: Type.Optional(Type.String({ description: "Drex model. Leave unset to use the configured default." })),
});

export default function drexDecide(pi: ExtensionAPI) {
	pi.registerProvider(naceProvider());
	pi.registerTool({
		name: "drex_decide",
		label: "Drex decide",
		description: DESCRIPTION,
		parameters: Params,
		annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
		async execute(_toolCallId, params, signal): Promise<AgentToolResult<Details>> {
			const result = await decide(params as DecideInput, configFromEnv(process.env), signal);
			if (!result.ok) {
				// An error result, not a throw: the agent sees the message and keeps working.
				return { content: [{ type: "text", text: result.error }], details: { error: result.error }, isError: true };
			}
			return {
				content: [{ type: "text", text: `${result.summary}\n${result.text}` }],
				details: result.response,
			};
		},
	});
}
