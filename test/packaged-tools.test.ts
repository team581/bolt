import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { juniorBundle } from "./junior-bundle.ts";

it("discovers both name-loaded tool packages and ships their skills and CLIs", async () => {
	const bundle = juniorBundle("package-discovery-");
	const exports = bundle.source.slice(bundle.source.lastIndexOf("export {"));
	const alias = /\bdiscoverInstalledPluginPackageContent as ([\w$]+)/u.exec(exports)?.[1];
	if (alias === undefined) throw new Error("Junior's package discovery API moved");
	const module = (await import(pathToFileURL(bundle.path).href)) as Record<string, unknown>;
	const discover = module[alias] as (
		cwd: string,
		options: { packageNames: string[] },
	) => {
		skillRoots: string[];
		tracingIncludes: string[];
	};
	const require = createRequire(import.meta.url);
	const packages = [
		{ name: "wpilib-simulator", skill: "wpilib-simulator", cli: "wpilib-simulator" },
		{ name: "wpilog-parser", skill: "analyze-wpilog", cli: "wpilog" },
	];
	const content = discover(process.cwd(), { packageNames: packages.map(({ name }) => name) });
	for (const { name, skill, cli } of packages) {
		const root = dirname(require.resolve(`${name}/package.json`));
		const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { bin: Record<string, string> };
		expect(existsSync(join(root, manifest.bin[cli]!))).toBe(true);
		expect(content.skillRoots.map((skillRoot) => realpathSync(skillRoot))).toContain(
			realpathSync(join(root, "skills")),
		);
		expect(readFileSync(join(root, "skills", skill, "SKILL.md"), "utf8")).toContain(`name: ${skill}`);
		expect(content.tracingIncludes.some((include) => include.includes(`${name}/skills/`))).toBe(true);
	}
});
