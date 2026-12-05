import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { juniorBundle } from "./junior-bundle.ts";

it("retains the complete Bolt recipe across the Node 24 transition", async () => {
	vi.stubEnv("VERCEL_SANDBOX_WORKSPACE_DIR", "/workspace");
	try {
		await import("../server.ts");
		const bundle = juniorBundle("projection-");
		const exports = bundle.source.slice(bundle.source.lastIndexOf("export {"));
		const createName = /\bcreate as (\w+)/u.exec(exports)?.[1];
		const runtimeName = /\bSANDBOX_RUNTIME as (\w+)/u.exec(exports)?.[1];
		if (createName === undefined || runtimeName === undefined) throw new Error("Junior's snapshot profile API moved");
		const module = (await import(pathToFileURL(bundle.path).href)) as Record<string, unknown>;
		expect(module[runtimeName]).toBe("node24");
		const create = module[createName] as (runtime: string) => { hash: string };
		// Retain the previous Node 22 recipe hash to make unrelated recipe drift explicit.
		expect(create("node22").hash).toBe("524b73e39bc58dae448a03354fff112af14bb8c7bd32e2ff23fdd4e3108e38ea");
		expect(create("node24").hash).toBe("acfd4a092cee448ccfbbdd204fe603d211e7371391242b351dd83b66732dc367");
	} finally {
		vi.unstubAllEnvs();
	}
}, 15_000);
