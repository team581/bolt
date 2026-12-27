import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createDashboardApp } from "@sentry/junior-dashboard";
import { expect, it } from "vitest";
import { context } from "../server.ts";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

it("serves the exact rebuilt Dashboard browser assets from both server entries", async () => {
	const require = createRequire(import.meta.url);
	const dist = dirname(require.resolve("@sentry/junior-dashboard"));
	const standalone = (await import(pathToFileURL(join(dist, "app.js")).href)) as {
		createDashboardApp: typeof createDashboardApp;
	};
	const publicDir = join(dist, "public");
	const assets = readdirSync(publicDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
	for (const create of [createDashboardApp, standalone.createDashboardApp]) {
		const app = create({
			app: context,
			agentName: "Bolt",
			mockThreads: true,
			allowedDomains: ["fixture.invalid"],
			auth: {
				getSession: () => Promise.resolve(null),
				handler: () => Promise.resolve(new Response(null, { status: 401 })),
				signInWithGoogle: () => Promise.resolve(new Response(null, { status: 401 })),
			},
		});
		for (const asset of assets) {
			const file = join(asset.parentPath, asset.name);
			const relative = file.slice(publicDir.length + 1);
			const response = await app.fetch(new Request(`http://localhost/_junior/dashboard/assets/${relative}`));
			expect(response.status, relative).toBe(200);
			expect(hash(new Uint8Array(await response.arrayBuffer())), relative).toBe(hash(readFileSync(file)));
		}
	}
}, 15_000);
