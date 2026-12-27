import { defineJuniorPlugins } from "@sentry/junior/plugins";
import { getVercelOidcToken } from "@vercel/oidc";
import { boltRuntimePlugin } from "./app/plugins/bolt-runtime.ts";
import { githubMembershipPlugin } from "./app/plugins/github-membership.ts";
import { googleGroupsPlugin } from "./app/plugins/google-groups.ts";
import { googleWorkspacePlugins } from "./app/plugins/google-workspace.ts";

export const plugins = defineJuniorPlugins([
	boltRuntimePlugin(),
	{
		manifest: {
			accounts: {
				userOAuth: false,
				// The Junior patch lets DogLog decide which tools the team grant exposes.
				serviceAccount: { tools: ["*"] },
			},
			name: "doglog",
			displayName: "DogLog Cloud",
			description:
				"Find DogLog Cloud runs, download robot logs with file_get, and work with shared dashboards and robot projects",
			mcp: { transport: "http", url: "https://api.doglog.studio/mcp" },
		},
	},
	{
		// Fetch accepts Bolt's Vercel OIDC token; `mcpAccessToken` comes from the Junior patches in patches/.
		hooks: { mcpAccessToken: () => getVercelOidcToken() },
		manifest: {
			name: "fetch",
			displayName: "Fetch",
			description: "Read and make Fetch metrics, and link Fetch runs and side-by-side video reviews",
			mcp: { transport: "http", url: "https://fetch.frc581.com/api/mcp" },
		},
	},
	githubMembershipPlugin(),
	googleGroupsPlugin(),
	...googleWorkspacePlugins(),
	"wpilib-simulator",
	"wpilog-parser",
]);
