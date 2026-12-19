import nock from "nock";
nock.disableNetConnect();
nock.enableNetConnect(/^(127\.0\.0\.1|localhost)(:\d+)?$/u);
nock("https://slack.com")
	.persist()
	.post("/api/team.info")
	.reply(200, { ok: true, team: { id: "T123", name: "Fixture", domain: "fixture" } });
