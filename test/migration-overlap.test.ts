import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

it("retains personal archive data while adopting shared child archive storage", () => {
	const require = createRequire(import.meta.url);
	const migration = readFileSync(
		join(
			dirname(require.resolve("@sentry/junior")),
			"../migrations/20261123172647_drop_legacy_archive_columns/migration.sql",
		),
		"utf8",
	);
	const db = new DatabaseSync(":memory:");
	try {
		db.exec(
			"CREATE TABLE junior_conversations (conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT, archived_at TEXT, child_archived_at TEXT)",
		);
		db.exec("CREATE TABLE junior_conversation_participants (user_id TEXT, archived_at TEXT)");
		db.exec(
			"INSERT INTO junior_conversations VALUES ('root', NULL, NULL, NULL), ('child', 'root', NULL, '2026-12-20')",
		);
		db.exec("INSERT INTO junior_conversation_participants VALUES ('alice', '2026-12-21'), ('bob', NULL)");
		db.exec(migration);
		expect(
			db.prepare("SELECT user_id, archived_at FROM junior_conversation_participants ORDER BY user_id").all(),
		).toEqual([
			{ user_id: "alice", archived_at: "2026-12-21" },
			{ user_id: "bob", archived_at: null },
		]);
		expect(
			db.prepare("SELECT conversation_id, archived_at FROM junior_conversations ORDER BY conversation_id").all(),
		).toEqual([
			{ conversation_id: "child", archived_at: "2026-12-20" },
			{ conversation_id: "root", archived_at: null },
		]);
	} finally {
		db.close();
	}
});
