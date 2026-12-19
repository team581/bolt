import { expect, it, vi } from "vite-plus/test";
import { plugins } from "../plugins.ts";

const token = (id: string) =>
	"e30." +
	Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, sub: id })).toString("base64url") +
	".synthetic";

it("refreshes Fetch's bearer token through the configured OIDC hook", async ({ onTestFinished }) => {
	const plugin = plugins.registrations.find((entry) => entry.manifest.name === "fetch");
	expect(plugin?.manifest.mcp).toEqual({ transport: "http", url: "https://fetch.frc581.com/api/mcp" });
	if (!plugin?.hooks?.mcpAccessToken) throw new Error("Fetch requires its dynamic bearer token hook");
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", "");

	const first = token("first");
	const next = token("next");
	vi.stubEnv("VERCEL_OIDC_TOKEN", first);
	expect(await plugin.hooks.mcpAccessToken({ plugin: { name: "fetch" } })).toBe(first);
	vi.stubEnv("VERCEL_OIDC_TOKEN", next);
	expect(await plugin.hooks.mcpAccessToken({ plugin: { name: "fetch" } })).toBe(next);
});
