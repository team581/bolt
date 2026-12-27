import { createServer } from "node:http";
import { Script } from "node:vm";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { PluginHooks } from "@sentry/junior-plugin-api";
import { describe, expect, it, vi } from "vitest";
import { bundledSection, juniorBundle } from "./junior-bundle.ts";

const runner = juniorBundle("", "// src/turn-steps/mcp-auth.ts");
const authCode = bundledSection(
	runner.source,
	"function createHookTokenMcpClientProvider(",
	"// src/turn-steps/mcp.ts",
);

function mcpFixture(hook?: PluginHooks["mcpAccessToken"]) {
	const plugin = { manifest: { name: "workspace", mcp: { url: "https://example.com/mcp" } } };
	const abortAgent = vi.fn();
	const oauth = vi.fn().mockResolvedValue({ authSessionId: "actor-oauth" });
	const jwt = vi.fn().mockReturnValue({ jwt: true });
	// Execute the installed, patched runtime with only its external services stubbed.
	const create = new Script(`${authCode}\ncreateMcpAuthOrchestration`).runInNewContext({
		getPlugins: () => [{ ...plugin, hooks: { mcpAccessToken: hook } }],
		createMcpOAuthClientProvider: oauth,
		createJwtBearerMcpClientProvider: jwt,
	}) as (
		app: object,
		input: object,
	) => {
		authProviderFactory: (plugin: object) => Promise<OAuthClientProvider | undefined>;
		onAuthorizationRequired: (name: string) => Promise<boolean>;
		getPendingPause: (name: string) => unknown;
	};
	return {
		plugin,
		abortAgent,
		oauth,
		jwt,
		auth: create(
			{ plugins: [{ ...plugin, hooks: { mcpAccessToken: hook } }] },
			{
				abortAgent,
				threadId: "conversation",
				sessionId: "session",
				actorId: "actor",
				recordPendingAuth: vi.fn(),
				getConfiguration: () => ({}),
			},
		),
	};
}

describe("Junior's dynamic MCP bearer-token patch", () => {
	it("authenticates real MCP HTTP requests with a freshly minted bearer token", async () => {
		let tokenNumber = 0;
		const { auth, plugin } = mcpFixture(() => `fixture-${++tokenNumber}`);
		const provider = await auth.authProviderFactory(plugin);
		const receivedTokens: Array<string | undefined> = [];
		const server = createServer((request, response) => {
			if (request.method !== "POST") {
				response.writeHead(405).end();
				return;
			}
			receivedTokens.push(request.headers.authorization);
			let body = "";
			request.setEncoding("utf8");
			request.on("data", (chunk: string) => {
				body += chunk;
			});
			request.on("end", () => {
				const message = JSON.parse(body) as { id?: number; method: string };
				if (message.id === undefined) {
					response.writeHead(202).end();
					return;
				}
				const result =
					message.method === "initialize"
						? {
								protocolVersion: "2025-11-25",
								capabilities: { tools: {} },
								serverInfo: { name: "fixture", version: "1" },
							}
						: { tools: [{ name: "fixture_read", inputSchema: { type: "object" } }] };
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
			});
		});
		await new Promise<void>((resolve) => {
			server.listen(0, "127.0.0.1", resolve);
		});
		const address = server.address();
		if (address === null || typeof address === "string") throw new Error("MCP fixture did not bind a port");
		const client = new Client({ name: "bolt-test", version: "1" });
		try {
			await client.connect(
				new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`), { authProvider: provider }),
			);
			expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["fixture_read"]);
			expect(receivedTokens.length).toBeGreaterThanOrEqual(3);
			expect(receivedTokens.every((token) => token?.startsWith("Bearer fixture-") === true)).toBe(true);
			expect(new Set(receivedTokens).size).toBe(receivedTokens.length);
		} finally {
			await client.close();
			await new Promise<void>((resolve, reject) => {
				server.close((error) => {
					if (error) reject(error);
					else resolve();
				});
			});
		}
	});

	it("refreshes tokens for every request and never starts actor OAuth", async () => {
		const hook = vi.fn().mockResolvedValueOnce("token-1").mockResolvedValueOnce("token-2");
		const { auth, plugin, oauth, abortAgent } = mcpFixture(hook);
		const provider = await auth.authProviderFactory(plugin);
		expect(await provider?.tokens()).toEqual({ access_token: "token-1", token_type: "Bearer" });
		expect(await provider?.tokens()).toEqual({ access_token: "token-2", token_type: "Bearer" });
		expect(hook).toHaveBeenNthCalledWith(2, { plugin: { name: "workspace" } });
		await expect(auth.onAuthorizationRequired("workspace")).resolves.toBe(false);
		expect(auth.getPendingPause("workspace")).toBeUndefined();
		expect(oauth).not.toHaveBeenCalled();
		expect(abortAgent).not.toHaveBeenCalled();
	});

	it("fails closed on token errors and refuses interactive authentication", async () => {
		const { auth, plugin } = mcpFixture(vi.fn().mockRejectedValue(new Error("mint failed")));
		const provider = await auth.authProviderFactory(plugin);
		await expect(provider?.tokens()).rejects.toThrow("mint failed");
		expect(() => provider?.redirectToAuthorization(new URL("https://example.com/auth"))).toThrow("non-interactive");
		expect(() => provider?.saveCodeVerifier("verifier")).toThrow("non-interactive");
		expect(() => provider?.codeVerifier()).toThrow("non-interactive");
	});

	it("keeps per-actor OAuth and JWT authentication for plugins without the hook", async () => {
		const { auth, plugin, oauth, jwt } = mcpFixture();
		await auth.authProviderFactory(plugin);
		expect(oauth).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ provider: "workspace", userId: "actor" }),
		);
		await auth.authProviderFactory({ manifest: { name: "jwt-plugin", mcp: { url: "https://example.com", auth: {} } } });
		expect(jwt).toHaveBeenCalledWith(expect.anything(), "jwt-plugin", "https://example.com", {});
	});

	it("does not use another plugin's token hook", async () => {
		const hook = vi.fn();
		const { auth, oauth } = mcpFixture(hook);
		await auth.authProviderFactory({ manifest: { name: "other-plugin" } });
		expect(hook).not.toHaveBeenCalled();
		expect(oauth).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: "other-plugin" }));
	});
});

it("keeps DogLog wildcard grants and named grants scoped", () => {
	const { source } = juniorBundle("", "function serviceAccountAllows(");
	const code = bundledSection(source, "function serviceAccountAllows(", "function serviceAccountOnly(");
	const allows = new Script(`${code}\nserviceAccountAllows`).runInNewContext() as (
		manifest: object,
		request: object,
	) => boolean;
	expect(allows({ accounts: { serviceAccount: { tools: ["*"] } } }, { tool: "file_get" })).toBe(true);
	expect(allows({ accounts: { serviceAccount: { tools: ["run_list"] } } }, { tool: "file_get" })).toBe(false);
});

it("keeps workspace member Slack access independent of browser domains", () => {
	const { source } = juniorBundle("", "function isSlackProfileDomainAllowed(");
	const code = bundledSection(source, "function isSlackProfileDomainAllowed(", "const SLACK_TRUSTED_TTL_MS");
	const allowed = new Script(`${code}\nisSlackProfileDomainAllowed`).runInNewContext() as (
		app: object,
		profile: object,
	) => boolean;
	expect(allowed({ config: { trust: { allowedDomains: ["pawth.invalid"] } } }, { email: "member@example.com" })).toBe(
		true,
	);
});

it("omits public preview creation from the actual sandbox tool table", () => {
	const { source } = juniorBundle("", "// src/app/tool-support/file-tools.ts");
	const section = bundledSection(source, "const fileTools = toolTable(", "// src/");
	expect(section).not.toMatch(/\bcreatePreview:/u);
	for (const name of ["viewImage", "sendFiles", "loadAttachment"]) expect(section).toContain(name);
});
