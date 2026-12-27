import "./network-fixture.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createJuniorApi } from "@sentry/junior/api";
import type { User } from "@sentry/junior-plugin-api";
import { context } from "../../../server.ts";

const database = new URL(process.env.DATABASE_URL ?? "");
assert.equal(database.hostname, "127.0.0.1");
assert.equal(database.pathname, "/bolt_junior_rollout");
const state = JSON.parse(readFileSync(process.env.BOLT_ROLLOUT_STATE_FILE ?? "", "utf8")) as { viewers: User[] };
const [alice, bob, outsider] = state.viewers;
assert.ok(alice && bob && outsider);
const root = "slack:C123:1700000000.000100";
const privateRoot = "slack:C124:1700000000.000300";
const require = createRequire(import.meta.resolve("@sentry/junior"));
const { Hono } = require("hono") as { Hono: new () => ReturnType<typeof createJuniorApi> };
const api = (viewer: User) => {
	const app = new Hono();
	app.use("*", async (c, next) => {
		c.set("viewer", viewer);
		await next();
	});
	app.route("/", createJuniorApi({ app: context }));
	return app;
};
function request(viewer: User, path: string, body?: object, method = "POST") {
	return api(viewer).request(
		"http://localhost/api/threads" + path,
		body === undefined ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
	);
}
async function detail(viewer: User, id: string) {
	const response = await request(viewer, "/" + encodeURIComponent(id));
	assert.equal(response.status, 200, await response.clone().text());
	return (await response.json()) as { archivedAt: string | null; lastSeenAt: string };
}
async function feed(viewer: User, status: string) {
	const response = await request(viewer, "?status=" + status);
	assert.equal(response.status, 200, await response.clone().text());
	return ((await response.json()) as { threads: { threadId: string }[] }).threads.map((t) => t.threadId);
}
try {
	assert.notEqual((await detail(alice, root)).archivedAt, null);
	assert.equal((await detail(bob, root)).archivedAt, null);
	assert.ok((await feed(alice, "archived")).includes(root));
	assert.ok((await feed(bob, "active")).includes(root));
	const denied = await request(outsider, "/" + encodeURIComponent(privateRoot));
	assert.equal(denied.status, 200);
	const deniedBody = (await denied.json()) as { eventHistory: object };
	assert.equal(JSON.stringify(deniedBody).includes("SYNTHETIC_PRIVATE_HISTORY"), false);
	assert.deepEqual(deniedBody.eventHistory, { status: "redacted", reason: "non_public_conversation" });
	const restored = await request(alice, "/archive", {
		archived: false,
		threads: [{ threadId: root, lastSeenAt: (await detail(alice, root)).lastSeenAt }],
	});
	assert.equal(restored.status, 200, await restored.clone().text());
	assert.equal((await detail(alice, root)).archivedAt, null);
	await context.stores.threads.createChild({
		childThreadId: "agent:forward-child",
		parentThreadId: privateRoot,
		kind: "task",
		nowMs: Date.now(),
	});
	const child = await context.stores.threads.get({ threadId: "agent:forward-child" });
	assert.equal(child?.visibility, "private");
	assert.equal(child?.location?.provider, "slack");
	const owned = await request(alice, "/" + encodeURIComponent(privateRoot));
	assert.equal(JSON.stringify(await owned.json()).includes("SYNTHETIC_PRIVATE_HISTORY"), true);
	const childDetail = await detail(alice, "agent:forward-child");
	const childArchive = await request(alice, "/archive", {
		threads: [{ threadId: "agent:forward-child", lastSeenAt: childDetail.lastSeenAt }],
	});
	assert.equal(childArchive.status, 200, await childArchive.clone().text());
	assert.notEqual((await detail(bob, "agent:forward-child")).archivedAt, null);
	const leave = await api(alice).request(
		"http://localhost/api/threads/" + encodeURIComponent(root) + "/participants/me",
		{ method: "DELETE" },
	);
	assert.equal(leave.status, 200, await leave.clone().text());
	assert.equal((await feed(alice, "active")).includes(root), false);
	assert.equal((await feed(bob, "active")).includes(root), true);

	const [parent] = await context.sql.query<{ archived_at: string | null }>(
		"SELECT archived_at FROM junior_threads WHERE thread_id = $1",
		[root],
	);
	assert.equal(parent?.archived_at, null);
	console.log(
		"PASS installed forward HTTP entry points: personal archives, restore, private visibility, late child Location and unchanged shared root",
	);
} finally {
	await context.close();
}
