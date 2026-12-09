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
		// The full dependency/postinstall profile after patching robot sim libraries for glibc 2.34 on 2026-12-09.
		expect(create("node22").hash).toBe("f6608b3a2093d04b4a63e19f866a5d6d5115084f837e48fd0705a79564e07bba");
	} finally {
		vi.unstubAllEnvs();
	}
});
