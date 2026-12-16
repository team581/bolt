import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import { genericOAuth, type GenericOAuthConfig } from "better-auth/plugins/generic-oauth";
import { decodeJwt } from "jose";

const issuer = "https://pawth.frc581.com";
export const identityDomain = "pawth.invalid";

function createAuth(baseURL: string) {
	const local = new URL(baseURL).origin === "http://localhost:3000";
	const clientSecret = local ? undefined : process.env.PAWTH_CLIENT_SECRET;
	if (!local && (clientSecret ?? "").trim() === "") throw new Error("PAWTH_CLIENT_SECRET is required");
	const secret = process.env.JUNIOR_SECRET ?? "";
	if (!secret.trim()) throw new Error("JUNIOR_SECRET is required");
	const provider = {
		providerId: "pawth",
		discoveryUrl: issuer + "/.well-known/openid-configuration",
		clientId: local ? "bolt-local" : "bolt",
		clientSecret,
		tokenEndpointAuth: local ? { method: "none" } : { method: "client_secret_basic" },
		scopes: ["openid"],
		requireIdTokenVerification: true,
		overrideUserInfo: true,
		getUserInfo({ idToken }) {
			if (idToken === undefined) return Promise.resolve(null);
			// Better Auth verifies the signature and nonce before calling this hook.
			const { sub, iss, name, exp } = decodeJwt(idToken);
			if (iss !== issuer || sub === undefined || typeof exp !== "number" || typeof name !== "string")
				return Promise.resolve(null);
			// Junior keys viewers by email. Pawth supplies a stable subject instead.
			const id = createHash("sha256")
				.update(issuer + "\0" + sub)
				.digest("hex");
			return Promise.resolve({ sub, name, exp, email: id + "@" + identityDomain, emailVerified: true });
		},
		mapProfileToUser: ({ exp }) => ({ pawthExp: exp }),
	} satisfies GenericOAuthConfig;
	return betterAuth({
		baseURL,
		secret,
		advanced: { cookiePrefix: "bolt" },
		account: { storeStateStrategy: "cookie", storeAccountCookie: false },
		user: { additionalFields: { pawthExp: { type: "number" } } },
		session: {
			expiresIn: 600,
			disableSessionRefresh: true,
			cookieCache: { enabled: true, strategy: "jwe", maxAge: 600, refreshCache: false },
		},
		plugins: [genericOAuth({ config: [provider] })],
	});
}

export function pawthAuth(baseURL: string) {
	let instance: ReturnType<typeof createAuth> | undefined;
	const auth = () => (instance ??= createAuth(baseURL));
	return {
		handler(request: Request) {
			const path = new URL(request.url).pathname;
			// Only Pawth can supply the expiration field. Keep profile edits and other auth routes private.
			if (path !== "/api/auth/callback/pawth" && path !== "/api/auth/sign-out" && path !== "/api/auth/error")
				return new Response(null, { status: 404 });
			return auth().handler(request);
		},
		async getSession(request: Request) {
			const session = await auth().api.getSession({ headers: request.headers });
			if (!session || !Number.isFinite(session.user.pawthExp) || session.user.pawthExp <= Date.now() / 1000)
				return null;
			const { email, emailVerified, name } = session.user;
			return { user: { email, emailVerified, name } };
		},
		async signInWithGoogle(request: Request, callbackURL: string, errorCallbackURL: string) {
			const { headers } = await auth().api.signInSocial({
				body: { provider: "pawth", callbackURL, errorCallbackURL },
				headers: request.headers,
				returnHeaders: true,
			});
			return new Response(null, { status: 302, headers });
		},
	};
}
