import "./network-fixture.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import type { User } from "@sentry/junior-plugin-api";
import { runtime, type Runtime, type RuntimeApi } from "./runtime-exports.ts";

const mode = process.argv[2];
const databaseURL = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(databaseURL.hostname));
assert.equal(databaseURL.pathname, "/bolt_junior_rollout");
const old = runtime(process.env.BOLT_PREVIOUS_CHECKOUT);
const next = runtime(process.env.BOLT_CANDIDATE_CHECKOUT);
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
async function feed(r: Runtime, viewer: User, status: string) {
	const res = await api(r, viewer, "?status=" + status);
	assert.equal(res.status, 200, await res.clone().text());
	return ((await res.json()) as { conversations: { conversationId: string }[] }).conversations.map(
		(c) => c.conversationId,
	);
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
		await s.createChild({ childConversationId: before, parentConversationId: root, kind: "thread", nowMs: time });
		await archive(old, first, root, true);
		for (const v of viewers.slice(0, 2)) await archive(old, v, allRoot, true);
		assert.equal(await isArchived(old, first, root), true);
		assert.equal(await isArchived(old, viewers[1]!, root), false);
		writeFileSync(stateFile, JSON.stringify({ viewers }));
		console.log("PASS old runtime seed: partial/all personal archives, pre-migration child, public/private roots");
	} else {
		const {
			viewers: [a, b, outsider],
		} = JSON.parse(readFileSync(stateFile, "utf8")) as { viewers: User[] };
		assert.ok(a);
		assert.ok(b);
		assert.ok(outsider);
		const os = await store(old);
		const ns = await store(next);
		const q = await sql(next);
		if (mode === "overlap") {
			assert.equal(await isArchived(next, a, root), true);
			assert.equal(await isArchived(next, b, root), false);
			for (const v of [a, b]) assert.equal(await isArchived(next, v, allRoot), true);
			assert.equal((await feed(next, a, "active")).includes(root), false);
			assert.equal((await feed(next, b, "active")).includes(root), true);
			await archive(old, a, root, false);
			assert.equal(await isArchived(next, a, root), false);
			await archive(next, a, root, true);
			assert.equal(await isArchived(old, a, root), true);
			await archive(next, b, root, true);
			assert.equal(await isArchived(old, b, root), true);
			await archive(old, b, root, false);
			assert.equal(await isArchived(next, b, root), false);
			await Promise.all([archive(old, a, root, true), archive(next, b, root, false)]);
			assert.equal(await isArchived(next, a, root), true);
			assert.equal(await isArchived(old, b, root), false);
			const denied = await api(next, outsider, "/" + encodeURIComponent(root) + "/archive", {
				archived: true,
				lastSeenAt: new Date(time).toISOString(),
			});
			assert.equal(denied.status, 404);
			await archive(old, a, before, true);
			assert.equal(typeof (await detail(next, b, before)).childArchivedAt, "string");
			await archive(next, b, before, false);
			assert.equal((await detail(old, a, before)).childArchivedAt, null);
			console.log(
				"PASS archive API/feed: both upgrade directions, partial/all marks, mixed/concurrent writes, outsider denied, shared child archive/restore",
			);
			for (const [id, visibility] of [
				[root, "public"],
				[privateRoot, "private"],
			] as const) {
				const late = id === root ? "agent:fixture-late-public" : "agent:fixture-late-private";
				await os.createChild({ childConversationId: late, parentConversationId: id, kind: "task", nowMs: time });
				const [raw] = await q.query(
					"SELECT destination_id,location_json FROM junior_conversations WHERE conversation_id=$1",
					[late],
				);
				assert.ok(raw);
				// The actual deployed 0.286 baseline already writes child Locations.
				// Preserve both native populated rows and legacy null rows if encountered.
				assert.ok(raw.location_json !== null || raw.destination_id === null);
				const resolved = await ns.get({ conversationId: late });
				const parent = await ns.get({ conversationId: id });
				assert.ok(resolved);
				assert.ok(parent);
				assert.deepEqual(resolved.location, parent.location);
				assert.equal(resolved.visibility, visibility);
				const nested = late + ":new";
				await ns.createChild({ childConversationId: nested, parentConversationId: late, kind: "thread", nowMs: time });
				const nestedOld = nested + ":old";
				await os.createChild({
					childConversationId: nestedOld,
					parentConversationId: nested,
					kind: "task",
					nowMs: time,
				});
				assert.deepEqual((await ns.get({ conversationId: nestedOld }))?.location, parent.location);
				assert.equal((await ns.get({ conversationId: nestedOld }))?.visibility, visibility);
			}
			assert.ok((await ns.get({ conversationId: before }))?.location);
			await ns.createChild({
				childConversationId: "agent:fixture-own",
				parentConversationId: root,
				kind: "task",
				nowMs: time,
			});
			const own = await ns.get({ conversationId: "agent:fixture-own" });
			await os.recordExecution({
				conversationId: "agent:fixture-own",
				createdAtMs: time,
				lastActivityAtMs: time,
				updatedAtMs: time + 1,
				execution: { status: "idle", updatedAtMs: time + 1 },
			});
			assert.deepEqual((await ns.get({ conversationId: "agent:fixture-own" }))?.location, own?.location);
			await os.createChild({
				childConversationId: "agent:fixture-cycle",
				parentConversationId: root,
				kind: "task",
				nowMs: time,
			});
			await q.query(
				"UPDATE junior_conversations SET parent_conversation_id=conversation_id, destination_id=NULL, location_json=NULL WHERE conversation_id=$1",
				["agent:fixture-cycle"],
			);
			const broken = await ns.get({ conversationId: "agent:fixture-cycle" });
			assert.equal(broken?.location, undefined);
			assert.equal(broken?.visibility, undefined);
			const access = await next.get("readConversationAccessFromSql");
			const db = (await next.get("getDb"))();
			const publicAccess = await access(db, [root, privateRoot], outsider);
			assert.equal(publicAccess.get(root)?.canViewPrivateContent, true);
			assert.equal(publicAccess.get(privateRoot)?.canViewPrivateContent, false);
			assert.equal((await access(db, [privateRoot], a)).get(privateRoot)?.canViewPrivateContent, true);
			const deniedAccess = (await access(db, ["agent:fixture-late-private"], outsider)).get(
				"agent:fixture-late-private",
			);
			assert.equal(deniedAccess?.canViewPrivateContent, false);
			console.log(
				"PASS actual old/new stores: late public/private children, old/new/old nesting, backfill, existing own Location, cyclic fail-closed, outsider private denial",
			);

			const participantsBefore = await q.query(
				"SELECT user_id,root_conversation_id FROM junior_conversation_participants ORDER BY user_id,root_conversation_id",
			);
			const rowsBefore = await q.query(
				"SELECT conversation_id,child_archived_at,archived_at FROM junior_conversations ORDER BY conversation_id",
			);
			for (const id of [root, privateRoot]) {
				const deniedUnsubscribe = await api(next, outsider, "/" + encodeURIComponent(id) + "/subscription", {
					subscribed: false,
				});
				assert.equal(deniedUnsubscribe.status, 404);
			}
			const unsubscribe = await api(next, a, "/" + encodeURIComponent(root) + "/subscription", { subscribed: false });
			assert.equal(unsubscribe.status, 200, await unsubscribe.clone().text());
			assert.equal((await feed(next, a, "active")).includes(root), false);
			assert.equal((await feed(next, b, "active")).includes(root), true);
			const last = await api(next, b, "/" + encodeURIComponent(root) + "/subscription", { subscribed: false });
			assert.equal(last.status, 200);
			assert.equal(await isArchived(old, b, root), true);
			assert.equal((await feed(next, a, "archived")).includes(root), true);
			assert.deepEqual(
				await q.query(
					"SELECT conversation_id,child_archived_at,archived_at FROM junior_conversations ORDER BY conversation_id",
				),
				rowsBefore,
			);
			assert.equal(await isArchived(old, a, root), true);
			assert.deepEqual(
				await q.query(
					"SELECT user_id,root_conversation_id FROM junior_conversation_participants ORDER BY user_id,root_conversation_id",
				),
				participantsBefore,
			);
			console.log(
				"PASS native subscription route: public/private outsider denied, member unsubscribe, other viewer unchanged, old reader, all conversation rows retained",
			);
		} else if (mode === "rollback") {
			await archive(old, a, root, false);
			const unsub = await q.query(
				"SELECT unsubscribed_at FROM junior_conversation_participants WHERE user_id=$1 AND root_conversation_id=$2",
				[a.id, root],
			);
			assert.equal(unsub.length, 1);
			assert.ok(unsub[0]?.unsubscribed_at !== null && unsub[0]?.unsubscribed_at !== undefined);
			assert.equal(await isArchived(old, a, root), false);
			await os.createChild({
				childConversationId: "agent:fixture-rollback",
				parentConversationId: privateRoot,
				kind: "task",
				nowMs: time,
			});
			const chain = await (await old.get("readConversationLineage"))("agent:fixture-rollback");
			assert.equal(chain[0]?.visibility, "private");
			console.log("PASS fresh old process: rollback restore and late private child write/read after 88 migrations");
		} else if (mode === "reupgrade") {
			assert.equal((await feed(next, a, "active")).includes(root), false);
			const sub = await api(next, a, "/" + encodeURIComponent(root) + "/subscription", { subscribed: true });
			assert.equal(sub.status, 200);
			assert.equal((await feed(next, a, "active")).includes(root), true);
			assert.equal(await isArchived(next, a, root), false);
			assert.equal((await ns.get({ conversationId: "agent:fixture-rollback" }))?.visibility, "private");
			await archive(next, b, root, true);
			assert.equal(await isArchived(old, b, root), true);
			console.log("PASS fresh new process: reads rollback writes and old process reads new archive");
		} else throw new Error("Unknown phase");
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
