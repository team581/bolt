import "./network-fixture.ts";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { runtime } from "./runtime-exports.ts";
const old = runtime(process.env.BOLT_PREVIOUS_CHECKOUT);
const next = runtime(process.env.BOLT_CANDIDATE_CHECKOUT);
const execute = await next.get("executeAgentRun");
const privacy = await next.get("getCurrentConversationPrivacy");
const { createFauxCore, fauxAssistantMessage } = (await import(
	pathToFileURL(join(next.dist, "../../../@earendil-works/pi-ai/dist/providers/faux.js")).href
)) as {
	createFauxCore(
		this: void,
		options: { api: string; provider: string },
	): {
		setResponses(responses: Array<() => Promise<unknown>>): void;
		stream: unknown;
	};
	fauxAssistantMessage(this: void, text: string): unknown;
};
try {
	for (const visibility of ["public", "private"]) {
		const id = "local:fixture:agent-" + visibility;
		const root = visibility === "public" ? "slack:C123:1700000000.000100" : "slack:C124:1700000000.000300";
		await (
			await old.get("getConversationStore")
		)().createChild({ childConversationId: id, parentConversationId: root, kind: "task" });
		let observed: string | undefined;
		const delivered: unknown[] = [];
		const model = createFauxCore({ api: "test", provider: "test" });
		model.setResponses([
			() => {
				observed = privacy();
				return Promise.resolve(fauxAssistantMessage("Synthetic result."));
			},
		]);
		const result = await execute(
			{
				conversationId: id,
				parentConversationId: root,
				turnId: "fixture-turn-" + visibility,
				instruction: { text: "Reply with a short synthetic result; do not use tools." },
				source: { kind: "local", conversationId: id, visibility: "private" },
				destination: { platform: "local", conversationId: id },
				disabledFeatures: ["interactive-auth", "subagents"],
				deadlineAtMs: Date.now() + 30000,
				delivery: (message: unknown) => {
					delivered.push(message);
					return Promise.resolve();
				},
			},
			model.stream,
		);
		assert.equal(observed, visibility);
		assert.equal(delivered.length, 1);
		assert.notEqual(result, undefined);
		console.log(
			"PASS actual executeAgentRun for legacy late " +
				visibility +
				" child: fake LLM observes inherited privacy, local delivery completes",
		);
	}
} finally {
	for (const r of [old, next]) {
		await (
			await r.get("closeDb")
		)();
		await (
			await r.get("disconnectStateAdapter")
		)();
	}
}
