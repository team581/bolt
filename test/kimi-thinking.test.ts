import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { juniorBundle } from "./junior-bundle.ts";

it("keeps unsigned Kimi thinking separate from visible answers when replaying history", async () => {
	const bundle = juniorBundle("", "function resolveGatewayModel(");
	const alias = /resolveGatewayModel as (\w+)/u.exec(bundle.source)?.[1];
	if (alias === undefined) throw new Error("Junior's gateway resolver moved");
	const client = (await import(pathToFileURL(bundle.path).href)) as Record<string, unknown>;
	const resolve = client[alias] as (id: string) => { id: string; api: string; provider: string };
	const model = resolve("moonshotai/kimi-k3.1-pro");
	const pi = join(dirname(bundle.path), "../../../@earendil-works/pi-ai/dist");
	const anthropic = (await import(pathToFileURL(join(pi, "api/anthropic-messages.js")).href)) as {
		stream: (
			model: object,
			context: object,
			options: object,
		) => { result(): Promise<{ stopReason: string; content: { type: string; text?: string; thinking?: string }[] }> };
	};
	const draft = "SYNTHETIC_PRIVATE_THINKING_FIXTURE";
	const answer = "Synthetic final answer.";
	const events = [
		[
			"message_start",
			{
				message: {
					id: "fixture",
					type: "message",
					role: "assistant",
					model: model.id,
					content: [],
					usage: { input_tokens: 1, output_tokens: 0 },
				},
			},
		],
		["content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }],
		["content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: draft } }],
		["content_block_stop", { index: 0 }],
		["content_block_start", { index: 1, content_block: { type: "text", text: "" } }],
		["content_block_delta", { index: 1, delta: { type: "text_delta", text: answer } }],
		["content_block_stop", { index: 1 }],
		["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }],
		["message_stop", {}],
	] as const;
	const body = events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join("");
	let payload:
		| {
				messages: { role: string; content: { type: string; text?: string; thinking?: string; signature?: string }[] }[];
		  }
		| undefined;
	const response = await anthropic
		.stream(
			model,
			{
				messages: [
					{ role: "user", content: "Synthetic first question.", timestamp: 1 },
					{
						role: "assistant",
						api: model.api,
						provider: model.provider,
						model: model.id,
						timestamp: 2,
						stopReason: "stop",
						content: [
							{ type: "thinking", thinking: draft, thinkingSignature: "" },
							{ type: "text", text: "Earlier synthetic answer." },
						],
						usage: {
							input: 1,
							output: 1,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 2,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
					},
					{ role: "user", content: "Synthetic follow-up.", timestamp: 3 },
				],
			},
			{
				apiKey: "synthetic-key",
				maxRetries: 0,
				cacheRetention: "none",
				fetch: (_input: unknown, init: RequestInit) => {
					if (typeof init.body !== "string") throw new TypeError("Expected a JSON provider request body");
					payload = JSON.parse(init.body) as typeof payload;
					return Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
				},
			},
		)
		.result();
	expect(response.stopReason).toBe("stop");
	const replay = payload?.messages.find((message) => message.role === "assistant");
	expect(replay?.content).toContainEqual({ type: "thinking", thinking: draft, signature: "" });
	expect(replay?.content.filter((block) => block.type === "text").map((block) => block.text)).toEqual([
		"Earlier synthetic answer.",
	]);
	expect(response.content.filter((block) => block.type === "text").map((block) => block.text)).toEqual([answer]);
	expect(response.content.filter((block) => block.type === "thinking").map((block) => block.thinking)).toEqual([draft]);
});
