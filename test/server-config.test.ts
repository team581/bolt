import { pathToFileURL } from "node:url";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, it, vi } from "vitest";
import app from "../server.ts";
import { config } from "../src/config.ts";
import { juniorBundle } from "./junior-bundle.ts";

it("keeps Bolt's model and high reasoning after replacing model profiles", async () => {
	const bundle = juniorBundle("config-");
	const name = /getChatConfig as (\w+)/u.exec(bundle.source)?.[1];
	if (name === undefined) throw new Error("Junior no longer exports its runtime configuration");
	const module = (await import(pathToFileURL(bundle.path).href)) as Record<string, unknown>;
	const getChatConfig = module[name] as () => { bot: object };
	expect(getChatConfig().bot).toMatchObject({
		modelId: config.BOLT_MODEL_ID,
		reasoningLevel: "high",
		fastModelId: config.BOLT_REPLY_GATE_MODEL_ID,
		guardianModelId: config.BOLT_REPLY_GATE_MODEL_ID,
	});
});

const cookies = (r: Response) =>
	r.headers
		.getSetCookie()
		.map((c) => c.split(";")[0])
		.join("; ");

it("admits a groupless Pawth member only after a valid code exchange", async ({ onTestFinished }) => {
	const origin = config.JUNIOR_BASE_URL ?? "http://localhost:3000";
	const issuer = "https://pawth.frc581.com";
	const { publicKey, privateKey } = await generateKeyPair("RS256");
	const jwk = await exportJWK(publicKey);
	let idToken = "";
	vi.stubEnv("JUNIOR_SECRET", "synthetic-session-secret-for-bolt-testing-only");
	vi.stubEnv("PAWTH_CLIENT_SECRET", "0123456789abcdef");
	onTestFinished(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});
	const exchange = vi.fn();
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		switch (request.url) {
			case issuer + "/.well-known/openid-configuration":
				return Response.json({
					issuer,
					authorization_endpoint: issuer + "/authorize",
					token_endpoint: issuer + "/token",
					id_token_signing_alg_values_supported: ["RS256"],
					jwks_uri: issuer + "/jwks",
				});
			case issuer + "/jwks":
				return Response.json({ keys: [jwk] });
			case issuer + "/token":
				exchange(
					new Headers(init?.headers).get("authorization"),
					new URLSearchParams(await request.text()).get("code_verifier"),
				);
				return Response.json({ access_token: "test", token_type: "Bearer", id_token: idToken });
			default:
				throw new Error("Unexpected request");
		}
	});
	const login = (cookie = "") =>
		app.fetch(new Request(origin + "/auth/login?next=%2Fconversations", { headers: { cookie } }));
	const response = await login();
	const redirect = new URL(response.headers.get("location")!);
	expect(redirect.origin).toBe(issuer);
	const params = redirect.searchParams;
	expect(params.get("client_id")).toBe(origin === "http://localhost:3000" ? "bolt-local" : "bolt");
	expect(params.get("scope")).toBe("openid");
	expect(params.get("code_challenge_method")).toBe("S256");
	expect(params.get("redirect_uri")).toBe(origin + "/api/auth/callback/pawth");
	const cookie = cookies(response);
	const callback = (state: string) =>
		app.fetch(new Request(params.get("redirect_uri") + "?code=test&state=" + state, { headers: { cookie } }));
	const state = params.get("state")!;
	expect((await callback("wrong")).headers.get("location")).toContain("error=");
	expect(exchange).not.toHaveBeenCalled();
	const sign = (nonce: string, key: CryptoKey) =>
		new SignJWT({ nonce, groups: [], name: "Example" })
			.setProtectedHeader({ alg: "RS256" })
			.setIssuer(issuer)
			.setAudience(params.get("client_id")!)
			.setSubject("synthetic")
			.setIssuedAt()
			.setExpirationTime("1m")
			.sign(key);
	const nonce = params.get("nonce")!;
	idToken = await sign("wrong", privateKey);
	expect((await callback(state)).headers.get("location")).toContain("error=");
	idToken = await sign(nonce, (await generateKeyPair("RS256")).privateKey);
	expect((await callback(state)).headers.get("location")).toContain("error=");
	idToken = await sign(nonce, privateKey);
	const accepted = await callback(state);
	expect(accepted.headers.get("location")).toBe(origin + "/conversations");
	expect(exchange).toHaveBeenCalledWith(
		origin === "http://localhost:3000" ? null : "Basic " + btoa("bolt:0123456789abcdef"),
		expect.any(String),
	);
	const session = cookies(accepted);
	expect((await login(session)).headers.get("location")).toBe(origin + "/conversations");
	vi.useFakeTimers({ toFake: ["Date"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	vi.advanceTimersByTime(61000);
	expect(new URL((await login(session)).headers.get("location")!).origin).toBe(issuer);
	vi.useRealTimers();
	const update = await app.fetch(
		new Request(origin + "/api/auth/update-user", {
			method: "POST",
			headers: { origin, cookie: session, "content-type": "application/json" },
			body: JSON.stringify({ pawthExp: 9999999999 }),
		}),
	);
	expect(update.status).toBe(404);
	const logout = await app.fetch(
		new Request(origin + "/api/auth/sign-out", { method: "POST", headers: { origin, cookie: session } }),
	);
	expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
});
