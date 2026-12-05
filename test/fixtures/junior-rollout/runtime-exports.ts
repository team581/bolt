import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { User } from "@sentry/junior-plugin-api";

type Api = ReturnType<typeof import("@sentry/junior/api").createJuniorApi>;
export interface Conversation {
	location?: Record<string, unknown>;
	visibility?: "public" | "private";
}
interface Store {
	createChild(args: {
		childConversationId: string;
		parentConversationId: string;
		kind: "task" | "thread";
		nowMs?: number;
	}): Promise<void>;
	get(args: { conversationId: string }): Promise<Conversation | undefined>;
	recordActivity(args: Record<string, unknown>): Promise<void>;
	recordExecution(args: Record<string, unknown>): Promise<void>;
}
interface Sql {
	query<T = Record<string, unknown>>(statement: string, params?: unknown[]): Promise<T[]>;
	db(): unknown;
}
interface RuntimeFunctions {
	getConversationStore(): Store;
	getSqlExecutor(): Sql;
	resolveViewerUser(email: string): Promise<User | undefined>;
	createJuniorApi(): Api;
	getDb(): unknown;
	readConversationAccessFromSql(
		db: unknown,
		ids: string[],
		viewer: User,
	): Promise<Map<string, { canViewPrivateContent: boolean }>>;
	readConversationLineage(id: string): Promise<Conversation[]>;
	getCurrentConversationPrivacy(): "public" | "private" | undefined;
	executeAgentRun(run: Record<string, unknown>, stream: unknown): Promise<unknown>;
	closeDb(): Promise<void>;
	disconnectStateAdapter(): Promise<void>;
}

function bundleExportEntries(file: string): Array<readonly [string, { file: string; alias: string }]> {
	const source = readFileSync(file, "utf8");
	const block = /export \{([^}]+)\};?\s*$/u.exec(source)?.[1];
	if (block === undefined) return [];
	return block.split(",").map((part) => {
		const [name = "", alias] = part.trim().split(" as ");
		return [name, { file, alias: alias ?? name }] as const;
	});
}

function indexRuntimeExports(dist: string) {
	const exports = new Map<string, { file: string; alias: string }>();
	const files = readdirSync(dist).filter((name) => name.endsWith(".js"));
	for (const file of files) {
		for (const [name, entry] of bundleExportEntries(join(dist, file))) {
			if (!exports.has(name)) exports.set(name, entry);
		}
	}
	return exports;
}

/** Load real installed bundle exports, failing when upstream moves an entry point. */
export function runtime(root: string | undefined) {
	if (root === undefined) throw new Error("A rollout checkout is required");
	const require = createRequire(join(root, "package.json"));
	const dist = dirname(require.resolve("@sentry/junior"));
	const exports = indexRuntimeExports(dist);
	return {
		dist,
		require,
		dependencyRequire: createRequire(join(dist, "app.js")),
		async get<Name extends keyof RuntimeFunctions>(name: Name): Promise<RuntimeFunctions[Name]> {
			const item = exports.get(name);
			if (item === undefined) throw new Error(`No runtime export ${name}`);
			const module = (await import(pathToFileURL(item.file).href)) as Record<string, unknown>;
			return module[item.alias] as RuntimeFunctions[Name];
		},
	};
}
export type Runtime = ReturnType<typeof runtime>;
export type RuntimeApi = Api;
