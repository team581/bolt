import "./network-fixture.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { User } from "@sentry/junior-plugin-api";
import { runtime, type Runtime, type RuntimeApi } from "./runtime-exports.ts";

const mode = process.argv[2];
const databaseURL = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(databaseURL.hostname));
assert.equal(databaseURL.pathname, "/bolt_junior_rollout");
const old = runtime(process.env.BOLT_PREVIOUS_CHECKOUT);
const stateFile = process.env.BOLT_ROLLOUT_STATE_FILE;
assert.ok(typeof stateFile === "string" && stateFile.length > 0);
const root = "slack:C123:1700000000.000100";
const allRoot = "slack:C123:1700000000.000200";
const privateRoot = "slack:C124:1700000000.000300";
const before = "agent:fixture-before";
const time = 1700000000000;

async function store(r: Runtime) {
	return (await r.get("getConversationStore"))();
}
async function sql(r: Runtime) {
	return (await r.get("getSqlExecutor"))();
}
async function api(r: Runtime, viewer: User, path: string, body?: object) {
	const { Hono } = r.dependencyRequire("hono") as { Hono: new () => RuntimeApi };
	const app = new Hono();
	app.use("*", async (c, n) => {
		c.set("viewer", viewer);
		await n();
	});
	app.route("/", (await r.get("createJuniorApi"))());
	return app.request(
		"http://localhost/api/conversations" + path,
		body === undefined
			? {}
			: { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
	);
}
async function detail(r: Runtime, viewer: User, id: string) {
	const res = await api(r, viewer, "/" + encodeURIComponent(id));
	assert.equal(res.status, 200, await res.clone().text());
	return (await res.json()) as { lastSeenAt: string; archivedAt?: string | null; childArchivedAt?: string | null };
}
async function archive(r: Runtime, viewer: User, id: string, archived: boolean) {
	const d = await detail(r, viewer, id);
	const res = await api(r, viewer, "/" + encodeURIComponent(id) + "/archive", { archived, lastSeenAt: d.lastSeenAt });
	assert.equal(res.status, 200, await res.clone().text());
}
const isArchived = async (r: Runtime, v: User, id: string) => Boolean((await detail(r, v, id)).archivedAt);

try {
	if (mode === "seed") {
		const resolve = await old.get("resolveViewerUser");
		const resolvedViewers = await Promise.all(["a", "b", "outsider"].map((n) => resolve(n + "@fixture.invalid")));
		const viewers = resolvedViewers.filter((viewer): viewer is User => viewer !== undefined);
		assert.equal(viewers.length, 3);
		const [first] = viewers;
		assert.ok(first);
		const s = await store(old);
		const q = await sql(old);
		const plugin = old.require("@sentry/junior-plugin-api") as typeof import("@sentry/junior-plugin-api");
		for (const id of [root, allRoot, privateRoot]) {
			const channelId = id === privateRoot ? "C124" : "C123";
			const visibility = id === privateRoot ? "private" : "public";
			await s.recordActivity({
				conversationId: id,
				destination: { platform: "slack", teamId: "T123", channelId },
				sessionSource: plugin.createSlackSource({
					teamId: "T123",
					channelId,
					threadTs: id.split(":").at(-1),
					visibility,
				}),
				visibility,
				nowMs: time,
				title: "Synthetic " + id,
			});
			for (const viewer of viewers.slice(0, 2))
				await q.query(
					"INSERT INTO junior_conversation_participants(user_id,root_conversation_id,last_message_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
					[viewer.id, id, new Date(time)],
				);
		}
		await q.query(
			"INSERT INTO junior_conversation_events(conversation_id,seq,history_version,type,payload,created_at) SELECT conversation_id,0,0,'message',$1::jsonb,now() FROM junior_conversations WHERE conversation_id=$2",
			[
				JSON.stringify({
					type: "message",
					role: "user",
					messageId: "synthetic-private-message",
					text: "SYNTHETIC_PRIVATE_HISTORY",
				}),
				privateRoot,
			],
		);
		await s.createChild({ childConversationId: before, parentConversationId: root, kind: "thread", nowMs: time });
		await archive(old, first, root, true);
		for (const v of viewers.slice(0, 2)) await archive(old, v, allRoot, true);
		assert.equal(await isArchived(old, first, root), true);
		assert.equal(await isArchived(old, viewers[1]!, root), false);
		writeFileSync(stateFile, JSON.stringify({ viewers }));
		console.log("PASS old runtime seed: partial/all personal archives, pre-migration child, public/private roots");
	}
} finally {
	await (
		await old.get("closeDb")
	)();
	await (
		await old.get("disconnectStateAdapter")
	)();
}
