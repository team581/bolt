import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

type Deployment = {
	crons?: Array<{ path: string; schedule: string }>;
	routes?: Array<{ src?: string; dest?: string }>;
};
const deployment = JSON.parse(readFileSync(".vercel/output/config.json", "utf8")) as Deployment;
const crons = deployment.crons ?? [];
assert.equal(crons.find((cron) => cron.path === "/api/internal/heartbeat")?.schedule, "0 0 * * *");
assert.ok(crons.length > 0, "Junior must retain its daily heartbeat");
for (const cron of crons) {
	assert.match(
		cron.schedule,
		/^\d{1,2} \d{1,2} \* \* \*$/u,
		`${cron.path} must run at most once daily on Vercel Hobby`,
	);
	const [minute, hour] = cron.schedule.split(" ").map(Number);
	assert.ok(minute! < 60 && hour! < 24, `${cron.path} has an invalid daily schedule`);
}
console.log("Deployment checks passed: heartbeat and all generated cron schedules remain daily.");

const functionConfigs = readdirSync(".vercel/output/functions", { recursive: true, withFileTypes: true })
	.filter((entry) => entry.isFile() && entry.name === ".vc-config.json")
	.map((entry) => ({
		path: entry.parentPath,
		config: JSON.parse(readFileSync(`${entry.parentPath}/${entry.name}`, "utf8")) as {
			experimentalTriggers?: Array<{ type: string; topic: string; consumer?: string }>;
		},
	}));
assert.ok(functionConfigs.length <= 12, `Vercel Hobby supports 12 functions; generated ${functionConfigs.length}`);
const queueBindings = functionConfigs
	.flatMap(({ config }) => config.experimentalTriggers ?? [])
	.filter((binding) => binding.type === "queue/v2beta");
assert.equal(queueBindings.length, 13, "Every existing queue consumer must remain bound");
assert.equal(new Set(queueBindings.map(({ topic, consumer }) => `${topic}:${consumer}`)).size, 13);
const settled = functionConfigs.find(({ path }) => path.endsWith("/turn/settled.func"));
assert.deepEqual(
	settled?.config.experimentalTriggers?.map(({ consumer }) => consumer).toSorted(),
	[
		"api_Sinternal_Sautomations_Sturn-ended",
		"api_Sinternal_Sslack_Sturn-ended",
		"api_Sinternal_Sturn_Send-tasks",
	].toSorted(),
);
console.log(`Deployment function checks passed: ${functionConfigs.length} functions retain all 13 queue consumers.`);

for (const src of [
	"/api/internal/automations/turn-ended",
	"/api/internal/slack/turn-ended",
	"/api/internal/turn/end-tasks",
]) {
	const index = deployment.routes?.findIndex((route) => route.src === src) ?? -1;
	assert.ok(index >= 0, `${src} must retain its private function alias`);
	assert.equal(deployment.routes?.[index]?.dest, "/api/internal/turn/settled");
	const catchAll = deployment.routes?.findIndex((route) => route.dest === "/__server") ?? -1;
	assert.ok(catchAll >= 0, "The public application server route must remain available");
	assert.ok(index < catchAll, `${src} must never fall through to the public server`);
}
