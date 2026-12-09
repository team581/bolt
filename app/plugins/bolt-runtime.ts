import { defineJuniorPlugin, type BeforeToolExecuteHookContext, type PluginSandbox } from "@sentry/junior-plugin-api";
import { config } from "../../src/config.ts";
import { createGitHubInstallationToken } from "../../src/github-app.ts";

const FETCH_BUCKET = "fetch_storage";
const GCSFUSE_VERSION = "3.11.2";
const GCS_KEY_PATH = "/tmp/bolt-fetch-service-account.json";
const OWLET_VERSION = "26.3.0";
const REPOSITORY_URL = "https://github.com/team581/offseason-2026.git";

type RuntimeConfig = Pick<typeof config, "GCS_SERVICE_ACCOUNT_KEY" | "GITHUB_APP_BOT_EMAIL" | "GITHUB_APP_BOT_NAME">;

async function runOrThrow(
	sandbox: PluginSandbox,
	input: Parameters<PluginSandbox["run"]>[0],
	label: string,
): Promise<void> {
	const result = await sandbox.run(input);
	if (result.exitCode === 0) return;
	throw new Error(`${label} failed: ${result.stderr.trim() || result.stdout.trim() || "unknown error"}`);
}

async function configureGit(sandbox: PluginSandbox, runtimeConfig: RuntimeConfig): Promise<void> {
	await runOrThrow(
		sandbox,
		{ args: ["config", "--global", "user.name", runtimeConfig.GITHUB_APP_BOT_NAME], cmd: "git" },
		"git author-name setup",
	);
	await runOrThrow(
		sandbox,
		{ args: ["config", "--global", "user.email", runtimeConfig.GITHUB_APP_BOT_EMAIL], cmd: "git" },
		"git author-email setup",
	);
	await runOrThrow(
		sandbox,
		{
			args: ["config", "--global", "--replace-all", "credential.https://github.com.helper", ""],
			cmd: "git",
		},
		"GitHub credential-helper reset",
	);
	await runOrThrow(
		sandbox,
		{
			args: ["config", "--global", "--add", "credential.https://github.com.helper", "!gh auth git-credential"],
			cmd: "git",
		},
		"GitHub credential-helper setup",
	);
}

async function prepareRepository(sandbox: PluginSandbox): Promise<void> {
	const repositoryPath = `${sandbox.root}/offseason-2026`;
	const repositoryExists = await sandbox.run({ args: ["-d", `${repositoryPath}/.git`], cmd: "test" });
	if (repositoryExists.exitCode !== 0) {
		await runOrThrow(sandbox, { args: ["clone", REPOSITORY_URL, repositoryPath], cmd: "git" }, "repository clone");
		return;
	}

	const status = await sandbox.run({ args: ["-C", repositoryPath, "status", "--porcelain"], cmd: "git" });
	if (status.exitCode !== 0 || status.stdout.trim() !== "") return;

	await sandbox.run({ args: ["-C", repositoryPath, "pull", "--ff-only", "--quiet"], cmd: "git" });
}

async function mountFetchBucket(sandbox: PluginSandbox, serviceAccount: object): Promise<void> {
	const mountPath = `${sandbox.root}/fetch`;
	const mountStatus = await sandbox.run({ args: ["-q", mountPath], cmd: "mountpoint" });
	if (mountStatus.exitCode === 0) return;

	await runOrThrow(sandbox, { args: ["-p", mountPath], cmd: "mkdir", sudo: true }, "Fetch mount-directory setup");
	try {
		await sandbox.writeFile({ content: JSON.stringify(serviceAccount), mode: 0o600, path: GCS_KEY_PATH });
		await runOrThrow(
			sandbox,
			{
				args: ["--key-file", GCS_KEY_PATH, "--implicit-dirs", "-o", "ro,allow_other", FETCH_BUCKET, mountPath],
				cmd: "gcsfuse",
				sudo: true,
			},
			"Fetch bucket mount",
		);
	} finally {
		await sandbox.run({ args: ["-f", GCS_KEY_PATH], cmd: "rm", sudo: true });
	}
}

export async function prepareBoltSandbox(sandbox: PluginSandbox, runtimeConfig: RuntimeConfig = config): Promise<void> {
	await configureGit(sandbox, runtimeConfig);
	await prepareRepository(sandbox);
	await mountFetchBucket(sandbox, runtimeConfig.GCS_SERVICE_ACCOUNT_KEY);
}

export async function injectGitHubCredentials(
	context: Pick<BeforeToolExecuteHookContext, "env" | "tool">,
	createToken: () => Promise<string> = createGitHubInstallationToken,
): Promise<void> {
	if (context.tool.name !== "bash") return;
	const token = await createToken();
	context.env.set("GH_TOKEN", token);
	context.env.set("GITHUB_TOKEN", token);
}

const installGcsfuse = [
	"set -eu",
	"printf '%s\\n' '[gcsfuse]' 'name=gcsfuse (packages.cloud.google.com)' 'baseurl=https://packages.cloud.google.com/yum/repos/gcsfuse-el7-x86_64' 'enabled=1' 'gpgcheck=1' 'repo_gpgcheck=0' 'gpgkey=https://packages.cloud.google.com/yum/doc/yum-key.gpg https://packages.cloud.google.com/yum/doc/rpm-package-key.gpg' > /etc/yum.repos.d/gcsfuse.repo",
	`dnf install -y gcsfuse-${GCSFUSE_VERSION}`,
].join("\n");

const installOwlet = [
	"set -eu",
	'case "$(uname -m)" in',
	'  x86_64) asset="linuxx86-64"; sha256="71fd0e9800375def86dc843b434434046793e3f25cf3a851c6b4c904a6a26461" ;;',
	'  aarch64) asset="linuxarm64"; sha256="a7ad445abcd043f8868791e660cbdbb4dd0e10e5be6cb52fa37d2f1280d20564" ;;',
	'  *) echo "unsupported Owlet architecture: $(uname -m)" >&2; exit 1 ;;',
	"esac",
	'tmp="$(mktemp)"',
	"trap 'rm -f \"$tmp\"' EXIT",
	`curl --fail --location --silent --show-error "https://redist.ctr-electronics.com/tools/owlet/${OWLET_VERSION}/owlet-${OWLET_VERSION}-\${asset}" --output "$tmp"`,
	'echo "${sha256}  ${tmp}" | sha256sum --check --status',
	'install -D -m 0755 "$tmp" /usr/local/bin/owlet',
	"/usr/local/bin/owlet --version",
].join("\n");

const warmRepository = [
	"set -eu",
	"mkdir -p /workspace",
	`test -d /workspace/offseason-2026/.git || git clone --depth=1 ${REPOSITORY_URL} /workspace/offseason-2026`,
	"cd /workspace/offseason-2026",
	"./gradlew build --no-daemon --build-cache || true",
	"./gradlew --stop || true",
	"git clean -ffdX",
].join("\n");

// WPILib's and CTRE's Linux sim libraries ask libm for hypot@GLIBC_2.35 and hypotf@GLIBC_2.35, but Amazon
// Linux 2023 ships glibc 2.34. In Gradle's cached native zips, point that version reference at GLIBC_2.2.5,
// which every x86-64 glibc has for both functions. Gradle unzips by content, so builds pick up the patched zips.
const patchSimGlibc = `
import glob, os, struct, zipfile

def elf_hash(name):
    h = 0
    for c in name:
        h = (h << 4) + c
        g = h & 0xF0000000
        h = (h ^ (g >> 24)) & ~g
    return h

def patch(data):
    if data[:6] != bytes([0x7F]) + b"ELF" + bytes([2, 1]):
        return None
    shoff, = struct.unpack_from("<Q", data, 0x28)
    shentsize, shnum = struct.unpack_from("<HH", data, 0x3A)
    sections = [struct.unpack_from("<IIQQQQIIQQ", data, shoff + i * shentsize) for i in range(shnum)]
    verneed = next((s for s in sections if s[1] == 0x6FFFFFFE), None)
    if verneed is None:
        return None
    strtab, strsize = sections[verneed[6]][4:6]
    string = lambda offset: bytes(data[strtab + offset : data.index(0, strtab + offset)])
    target = b"GLIBC_2.2.5"
    target_offset = data.find(bytes(1) + target + bytes(1), strtab, strtab + strsize) + 1 - strtab
    changed = False
    need = verneed[4]
    while True:
        _, count, file_name, aux, next_need = struct.unpack_from("<HHIII", data, need)
        entry = need + aux
        for _ in range(count):
            _, flags, other, name, next_aux = struct.unpack_from("<IHHII", data, entry)
            if string(file_name) == b"libm.so.6" and string(name) == b"GLIBC_2.35":
                if target_offset <= 0:
                    raise SystemExit("no GLIBC_2.2.5 string to point hypot at")
                struct.pack_into("<IHHII", data, entry, elf_hash(target), flags, other, target_offset, next_aux)
                changed = True
            entry += next_aux
        if not next_need:
            break
        need += next_need
    return bytes(data) if changed else None

zips = glob.glob(os.path.expanduser("~/.gradle/caches/modules-2/files-2.1/*/*/*/*/*-linuxx86-64*.zip"))
print(f"checking {len(zips)} native zips")
for path in zips:
    with zipfile.ZipFile(path) as source:
        entries = [(info, source.read(info)) for info in source.infolist()]
    patched = [(info, patch(bytearray(data)) if ".so" in info.filename else None) for info, data in entries]
    if not any(data for _, data in patched):
        continue
    with zipfile.ZipFile(path + ".tmp", "w") as target:
        for (info, original), (_, data) in zip(entries, patched):
            target.writestr(info, data or original)
    os.replace(path + ".tmp", path)
    print(f"patched {path}")
`;

export function boltRuntimePlugin() {
	return defineJuniorPlugin({
		hooks: {
			beforeToolExecute: injectGitHubCredentials,
			sandboxPrepare: ({ sandbox }) => prepareBoltSandbox(sandbox),
		},
		manifest: {
			description: "Prepares Bolt's Java, GitHub, robot-code, and read-only Fetch sandbox environment.",
			displayName: "Bolt Runtime",
			name: "bolt-runtime",
			runtimeDependencies: [
				{ package: "git", type: "system" },
				{ package: "gh", type: "system" },
				{ package: "jq", type: "system" },
				{ package: "java-21-amazon-corretto-devel", type: "system" },
				{ package: "fuse", type: "system" },
			],
			runtimePostinstall: [
				{ args: ["-c", installGcsfuse], cmd: "sh", sudo: true },
				{ args: ["-c", installOwlet], cmd: "sh", sudo: true },
				{ args: ["add", "--global", "wpilog-parser", "wpilib-simulator"], cmd: "pnpm" },
				{ args: ["-c", warmRepository], cmd: "sh" },
				{ args: ["-I", "-c", patchSimGlibc], cmd: "python3" },
			],
		},
	});
}
