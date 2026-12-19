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
		// Preserve the complete current main recipe, including native glibc compatibility.
		expect(create("node22").hash).toBe("f6608b3a2093d04b4a63e19f866a5d6d5115084f837e48fd0705a79564e07bba");
		expect(create("node24").hash).toBe("982b837bce2905c738c2110dc55bffab74838d4e3b12295682c75c7453d085c3");
	} finally {
		vi.unstubAllEnvs();
	}
}, 15_000);
