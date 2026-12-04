import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { juniorBundle } from "./junior-bundle.ts";

it("retains the complete profile of Bolt's current production sandbox snapshot", async () => {
	vi.stubEnv("VERCEL_SANDBOX_WORKSPACE_DIR", "/workspace");
	try {
		await import("../server.ts");
		const bundle = juniorBundle("projection-");
		const exports = bundle.source.slice(bundle.source.lastIndexOf("export {"));
		const createName = /\bcreate as (\w+)/u.exec(exports)?.[1];
		const runtimeName = /\bSANDBOX_RUNTIME as (\w+)/u.exec(exports)?.[1];
		if (createName === undefined || runtimeName === undefined) throw new Error("Junior's snapshot profile API moved");
		const module = (await import(pathToFileURL(bundle.path).href)) as Record<string, unknown>;
		expect(module[runtimeName]).toBe("node22");
		const create = module[createName] as (runtime: string) => { hash: string };
		// The full dependency/postinstall profile after adding the wpilib-simulator CLI on 2026-12-04.
		expect(create("node22").hash).toBe("524b73e39bc58dae448a03354fff112af14bb8c7bd32e2ff23fdd4e3108e38ea");
	} finally {
		vi.unstubAllEnvs();
	}
});
