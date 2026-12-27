import { identityDomain, pawthAuth } from "./src/pawth.ts";
import { initSentry } from "@sentry/junior/instrumentation";

initSentry();

const [{ createApp }, { config }, { plugins }] = await Promise.all([
	import("@sentry/junior"),
	import("./src/config.ts"),
	import("./plugins.ts"),
]);

const baseURL = config.JUNIOR_BASE_URL ?? "http://localhost:3000";
const dashboard = { baseURL, authRequired: true, auth: pawthAuth(baseURL) };

const { app, context } = await createApp({
	allowedDomains: [identityDomain],
	dashboard,
	experimental: { "passive-routing": true },
	fastModelId: config.BOLT_REPLY_GATE_MODEL_ID,
	guardianModelId: config.BOLT_REPLY_GATE_MODEL_ID,
	modelId: config.BOLT_MODEL_ID,
	memory: { disableExtraction: true, disableRecall: true },
	plugins,
	sandbox: { vcpus: 2 },
});

export { context };
export default app;
