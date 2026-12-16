# Bolt

Bolt <img src="./bolt.png" alt="Image of Bolt the dog" width="24px"/> is Team 581's Slack agent for project management, robot-code questions, and WPILOG analysis.

Junior owns Slack ingestion, durable conversations, scheduled tasks, attachments, queues, and persistent Vercel Sandboxes. Bolt adds only its own instructions, skills, and a local sandbox-preparation plugin. It does not register Junior's GitHub, memory, or other provider plugins.

## Development

1. Install Docker and the mise tools with `mise install`.
2. Run `vp install`.
3. Copy `.env.example` to `.env.local` and fill in the required Slack, Junior, GitHub App, GCS, and AI Gateway values.
4. Free port 3000 and run `mise run dev`. Pitchfork starts Postgres and Redis, Junior applies migrations, and Nitro starts in the background. Open [Bolt](http://localhost:3000/conversations) to sign in. Pawth only accepts the local callback on port 3000. Use `pitchfork logs dev --tail` to follow logs and `pitchfork stop dev` to stop Bolt.
5. Enable Socket Mode on the test Slack app and create an app-level token with `connections:write`.
6. In a second terminal, run `mise run slack:socket`. The listener forwards Slack events to Junior at `JUNIOR_BASE_URL`, which defaults to `http://localhost:3000`.

Production continues to use Junior's HTTP webhook at `/api/webhooks/slack`; the Socket Mode listener is only a local development process.

Useful checks:

```sh
vp run check:junior
vp check
vp test
vp run build
```

The production release build additionally creates the cached Vercel Sandbox snapshot:

```sh
vp run build:release
```

## Runtime

- Agent instructions: [`app/SOUL.md`](./app/SOUL.md) and [`app/WORLD.md`](./app/WORLD.md)
- Custom skills: [`app/skills`](./app/skills)
- Sandbox setup: [`app/plugins/bolt-runtime.ts`](./app/plugins/bolt-runtime.ts)
- Production rollout: [`DEPLOYMENT.md`](./DEPLOYMENT.md)

The sandbox plugin installs Java 21, GitHub CLI, `jq`, Cloud Storage FUSE, `wpilog-parser` (including its `wpilog` CLI), and the `wpilib-simulator` CLI into Junior's snapshot. It maintains `/workspace/offseason-2026`, mounts `fetch_storage` read-only at `/workspace/fetch`, and injects a fresh GitHub App installation token into each Bash command. That token retains code and project permissions but has read-only membership access. Student team additions and removals use the server-side `github-membership` plugin, which keeps its membership-write token outside the sandbox and only operates on `team581/students`. Coach and organization-wide membership changes are manual.

The server-side `google-groups` plugin lists, adds, and removes membership in `students@team581.com` using personal Google emails. It shares `GOOGLE_SERVICE_ACCOUNT_KEY` with the read-only Workspace plugins, using separate token scopes for each integration. The account owns only the student group, stays outside the sandbox, and does not use domain-wide delegation. The sandbox's read-only Fetch credential remains separate in `GCS_SERVICE_ACCOUNT_KEY`. Coach group changes are manual. See [deployment setup](./DEPLOYMENT.md#google-student-group-membership) and the [Google Groups skill](./app/skills/manage-google-groups/SKILL.md).
