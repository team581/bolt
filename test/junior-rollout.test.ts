import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

const previous = process.env.BOLT_PREVIOUS_CHECKOUT;
const database = process.env.BOLT_ROLLOUT_DATABASE_URL;

it.skipIf(previous === undefined || database === undefined)(
	"upgrades the actual deployed schema and preserves personal archives, private history, subscriptions, and child state",
	() => {
		if (previous === undefined || database === undefined) throw new Error("Rollout fixtures are not configured");
		const url = new URL(database);
		if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/bolt_junior_rollout") {
			throw new Error("Rollout tests require a disposable local bolt_junior_rollout database");
		}
		const state = mkdtempSync(join(tmpdir(), "bolt-junior-rollout-"));
		const candidate = process.cwd();
		const fixtures = fileURLToPath(new URL("./fixtures/junior-rollout/", import.meta.url));
		const env = {
			...process.env,
			BOLT_CANDIDATE_CHECKOUT: candidate,
			BOLT_PREVIOUS_CHECKOUT: previous,
			BOLT_ROLLOUT_STATE_FILE: join(state, "state.json"),
			DATABASE_URL: database,
			JUNIOR_DATABASE_DRIVER: "postgres",
			JUNIOR_STATE_ADAPTER: "memory",
			JUNIOR_ATTACHMENT_STORAGE_PROVIDER: "memory",
		};
		const run = (cwd: string, script: string, args: string[] = []) => {
			execFileSync(process.execPath, [script, ...args], { cwd, env, stdio: "pipe", timeout: 60_000 });
		};
		try {
			run(previous, join(previous, "node_modules/@sentry/junior/bin/junior.mjs"), ["upgrade"]);
			run(candidate, join(fixtures, "seed-previous.ts"), ["seed"]);
			run(candidate, join(candidate, "node_modules/@sentry/junior/bin/junior.mjs"), ["upgrade"]);
			run(candidate, join(fixtures, "forward.ts"));
		} finally {
			rmSync(state, { recursive: true, force: true });
		}
	},
	120_000,
);
