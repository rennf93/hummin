import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { afterEach, expect, test } from "vitest";
import humminMemory, {
	enqueueDistill,
	enqueueFold,
	markProcessed,
	retryHeldDistills,
	triggerAutoFold,
} from "../extensions/hummin-memory.ts";

const dirs: string[] = [];
const originalMemory = process.env.HUMMIN_MEMORY_DIR;
const originalVault = process.env.HUMMIN_MEMORY_VAULT_DIR;
const originalPath = process.env.PATH;
const originalBin = process.env.HUMMIN_BIN;

afterEach(() => {
	if (originalMemory === undefined) delete process.env.HUMMIN_MEMORY_DIR;
	else process.env.HUMMIN_MEMORY_DIR = originalMemory;
	if (originalVault === undefined) delete process.env.HUMMIN_MEMORY_VAULT_DIR;
	else process.env.HUMMIN_MEMORY_VAULT_DIR = originalVault;
	if (originalPath === undefined) delete process.env.PATH;
	else process.env.PATH = originalPath;
	if (originalBin === undefined) delete process.env.HUMMIN_BIN;
	else process.env.HUMMIN_BIN = originalBin;
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function context(action: "allow" | "block") {
	let calls = 0;
	const prompts: string[] = [];
	const thinkings: (string | undefined)[] = [];
	const messages: string[] = [];
	return {
		modelRegistry: { getAvailable: () => [] },
		dispatch: async (input: { prompt: string; thinking?: string }) => {
			calls++;
			prompts.push(input.prompt);
			thinkings.push(input.thinking);
			return {
				action,
				reviewId: "review-memory-1",
				reason: action === "block" ? "held for explicit memory review" : "approved memory review",
				configuration: { provider: "zai", modelId: "glm-5.3-flash", thinking: "low" as const },
				receipt: {
					reviewId: "review-memory-1",
					fingerprint: "fp",
					kind: "memory-fold" as const,
					prompt: "memory",
					cwd: "/tmp",
					configuration: { provider: "zai", modelId: "glm-5.3-flash", thinking: "low" as const },
				},
			};
		},
		calls: () => calls,
		prompts,
		thinkings,
		messages,
		ui: { notify: (message: string) => messages.push(message) },
	};
}

test("distillation holds persist a held job without spawning, then use the approved tuple", async () => {
	const memory = tempDir("hummin-memory-dispatch-");
	process.env.HUMMIN_MEMORY_DIR = memory;
	const session = join(memory, "session.jsonl");
	writeFileSync(
		session,
		`${JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "x".repeat(180) }] } })}\n`,
	);
	const held = context("block");
	await enqueueDistill(session, "/tmp/project", false, { ...held, agentDir: tempDir("hummin-memory-reviews-") });
	// A held distill is not dropped: it is persisted with a held marker so the
	// next session start can retry it once. The hold itself lives in
	// child-dispatch-reviews.json and the ui notice.
	const pending = join(memory, "pending");
	expect(existsSync(pending)).toBe(true);
	const files = readdirSync(pending).filter((f) => f.endsWith(".json"));
	expect(files).toHaveLength(1);
	const job = JSON.parse(readFileSync(join(pending, files[0]), "utf8"));
	expect(job.held).toBe(true);
	expect(job.heldReason).toContain("held for explicit memory review");
	expect(typeof job.heldAt).toBe("string");
	expect(job.pendingPath).toBe(join(pending, files[0]));
	expect(job.sessionFile).toBe(session);
	expect(held.messages[0]).toContain("memory distillation held for dispatch review review-memory-1");
	expect(held.calls()).toBe(1);
});

// Regression: a session model without a "low" thinking level used to hold
// every distill/fold with "Unsupported thinking level for selected model", a
// block that carries no review id, so the job could never be released.
test("memory dispatch clamps an unsupported thinking level to the target model's levels", async () => {
	const memory = tempDir("hummin-memory-clamp-");
	process.env.HUMMIN_MEMORY_DIR = memory;
	const session = join(memory, "session.jsonl");
	writeFileSync(
		session,
		`${JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "x".repeat(180) }] } })}\n`,
	);
	// Non-reasoning target model: the "low" preference degrades to the model's
	// supported level and the dispatch proceeds (held only by the stubbed
	// review, which sees the clamped level).
	const clamped = context("block");
	await enqueueDistill(session, "/tmp/project", false, {
		...clamped,
		modelRegistry: {
			getAvailable: () => [{ provider: "zai", id: "glm-5.3-flash", reasoning: false } as unknown as Model<Api>],
		},
		agentDir: tempDir("hummin-memory-reviews-"),
	});
	expect(clamped.calls()).toBe(1);
	expect(clamped.thinkings[0]).toBe("off");
	// A model that supports "low" keeps the preference unchanged.
	const unchanged = context("block");
	await enqueueDistill(session, "/tmp/project", false, {
		...unchanged,
		modelRegistry: {
			getAvailable: () => [{ provider: "zai", id: "glm-5.3-flash", reasoning: true } as unknown as Model<Api>],
		},
		agentDir: tempDir("hummin-memory-reviews-"),
	});
	expect(unchanged.calls()).toBe(1);
	expect(unchanged.thinkings[0]).toBe("low");
});

function writeHeldJob(memory: string, overrides: Record<string, unknown> = {}): string {
	const pending = join(memory, "pending");
	mkdirSync(pending, { recursive: true });
	const path = join(pending, "held-job.json");
	writeFileSync(
		path,
		JSON.stringify({
			mode: "distill",
			memoryDir: memory,
			sessionFile: "/tmp/project/s1.jsonl",
			cwd: "/tmp/project",
			tail: "USER: x".padEnd(140, "x"),
			provider: "zai",
			modelId: "glm-5.3-flash",
			thinking: "low",
			pendingPath: path,
			project: "tmpproject",
			session: "s1.jsonl",
			held: true,
			heldReason: "held for explicit memory review",
			heldAt: new Date().toISOString(),
			...overrides,
		}),
	);
	return path;
}

test("retryHeldDistills re-dispatches an allowed held job once and clears the marker", async () => {
	const memory = tempDir("hummin-memory-held-allow-");
	process.env.HUMMIN_MEMORY_DIR = memory;
	// Mock hummin so the retried worker completes (NONE) and removes its
	// pending file instead of leaking a child past the test. HUMMIN_BIN pins
	// the mock: the worker's job now carries a cli spec resolved from the
	// parent's humminBinCommand(), which reads this env var first.
	const bin = tempDir("hummin-memory-held-bin-");
	const hummin = join(bin, "hummin");
	writeFileSync(hummin, "#!/bin/sh\necho NONE\n");
	chmodSync(hummin, 0o755);
	process.env.HUMMIN_BIN = hummin;
	const path = writeHeldJob(memory);
	const allowed = context("allow");
	const retried = await retryHeldDistills({ ...allowed, agentDir: tempDir("hummin-memory-reviews-") });
	expect(retried).toBe(1);
	// The rewrite clears the held marker before the worker spawns (read races
	// the child's completion, hence this immediate read).
	const job = JSON.parse(readFileSync(path, "utf8"));
	expect(job.held).toBeUndefined();
	expect(job.provider).toBe("zai");
	// The worker eventually consumes the job (NONE reply removes the file).
	for (let i = 0; i < 100 && existsSync(path); i++) await new Promise((resolve) => setTimeout(resolve, 50));
	expect(existsSync(path)).toBe(false);
});

test("retryHeldDistills drops the job when the retry blocks again", async () => {
	const memory = tempDir("hummin-memory-held-block-");
	process.env.HUMMIN_MEMORY_DIR = memory;
	const path = writeHeldJob(memory);
	const held = context("block");
	const retried = await retryHeldDistills({ ...held, agentDir: tempDir("hummin-memory-reviews-") });
	expect(retried).toBe(0);
	expect(existsSync(path)).toBe(false);
	expect(held.messages[0]).toContain("retry held again");
});

test("retryHeldDistills drops held jobs older than 24h or with a spent retry", async () => {
	const memory = tempDir("hummin-memory-held-expired-");
	process.env.HUMMIN_MEMORY_DIR = memory;
	const old = writeHeldJob(memory, {
		sessionFile: "/tmp/project/old.jsonl",
		heldAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
	});
	const spent = writeHeldJob(memory, { sessionFile: "/tmp/project/spent.jsonl", heldRetries: 1 });
	const undated = writeHeldJob(memory, { sessionFile: "/tmp/project/undated.jsonl", heldAt: undefined });
	const ctx = context("allow");
	await retryHeldDistills({ ...ctx, agentDir: tempDir("hummin-memory-reviews-") });
	expect(existsSync(old)).toBe(false);
	expect(existsSync(spent)).toBe(false);
	expect(existsSync(undated)).toBe(false);
	expect(ctx.calls()).toBe(0);
});

test("retryHeldDistills leaves fresh non-held pending jobs alone", async () => {
	const memory = tempDir("hummin-memory-held-skip-");
	process.env.HUMMIN_MEMORY_DIR = memory;
	const path = writeHeldJob(memory, { held: undefined, heldReason: undefined, heldAt: undefined });
	const ctx = context("allow");
	await retryHeldDistills({ ...ctx, agentDir: tempDir("hummin-memory-reviews-") });
	expect(existsSync(path)).toBe(true);
	expect(ctx.calls()).toBe(0);
});

test("explicit fold and automatic fold hold before their child launches", async () => {
	const vault = tempDir("hummin-memory-vault-dispatch-");
	process.env.HUMMIN_MEMORY_DIR = tempDir("hummin-memory-dispatch-");
	process.env.HUMMIN_MEMORY_VAULT_DIR = vault;
	mkdirSync(join(vault, "inbox"), { recursive: true });
	for (const name of ["lesson-a.md", "lesson-b.md", "lesson-c.md"])
		writeFileSync(join(vault, "inbox", name), "lesson\n");
	const held = context("block");
	const ctx = { ...held, agentDir: tempDir("hummin-memory-reviews-") };
	expect(await enqueueFold(vault, "test", ctx)).toBe(false);
	expect(existsSync(join(vault, ".fold-job.json"))).toBe(true);
	const bin = tempDir("hummin-memory-bin-");
	const hummin = join(bin, "hummin");
	const argsFile = join(bin, "args");
	writeFileSync(hummin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\necho spawned\n`);
	chmodSync(hummin, 0o755);
	process.env.HUMMIN_BIN = hummin;
	expect(await triggerAutoFold(vault, "test", ctx)).toBe(false);
	expect(held.calls()).toBe(2);
	const approved = context("allow");
	expect(await enqueueFold(vault, "approved", { ...approved, agentDir: tempDir("hummin-memory-reviews-") })).toBe(
		true,
	);
	for (let i = 0; i < 20 && !existsSync(join(vault, "fold.log")); i++)
		await new Promise((resolve) => setTimeout(resolve, 25));
	expect(readFileSync(join(vault, "fold.log"), "utf8")).toContain("spawned");
	expect(readFileSync(argsFile, "utf8").split("\n")).toEqual(
		expect.arrayContaining(["--provider", "zai", "--model", "glm-5.3-flash", "--thinking", "low"]),
	);
	expect(approved.calls()).toBe(1);
	const autoApproved = context("allow");
	expect(
		await triggerAutoFold(vault, "auto-approved", { ...autoApproved, agentDir: tempDir("hummin-memory-reviews-") }),
	).toBe(true);
	expect(autoApproved.calls()).toBe(1);
	expect(autoApproved.prompts[0]).toBe(
		"Fold the inbox lessons into the entity graph now, following AGENTS.md exactly.",
	);
});

test("automatic fold delegates to enqueueFold's locked worker path", async () => {
	const vault = tempDir("hummin-memory-auto-vault-");
	process.env.HUMMIN_MEMORY_DIR = tempDir("hummin-memory-auto-mem-");
	process.env.HUMMIN_MEMORY_VAULT_DIR = vault;
	mkdirSync(join(vault, "inbox"), { recursive: true });
	for (const name of ["lesson-a.md", "lesson-b.md", "lesson-c.md"])
		writeFileSync(join(vault, "inbox", name), "lesson\n");
	// Held: the fold job file is retained (no spawn), and the hold notifies
	// through ctx.ui.notify, exactly like an explicit /vault-fold hold.
	const held = context("block");
	expect(await triggerAutoFold(vault, "auto-held", { ...held, agentDir: tempDir("hummin-memory-reviews-") })).toBe(
		false,
	);
	expect(existsSync(join(vault, ".fold-job.json"))).toBe(true);
	const job = JSON.parse(readFileSync(join(vault, ".fold-job.json"), "utf8"));
	expect(job).toMatchObject({
		mode: "fold",
		vaultDir: vault,
		threshold: 1,
		force: true,
		label: "auto-held",
	});
	expect(held.messages[0]).toContain("memory fold held for dispatch review review-memory-1");
	// Approved: the worker consumes the job (removePending) and runs the fold
	// child - the old direct `hummin -p` spawn left neither file behind.
	const bin = tempDir("hummin-memory-auto-bin-");
	const argsFile = join(bin, "args");
	const autoHummin = join(bin, "hummin");
	writeFileSync(autoHummin, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\necho spawned\n`);
	chmodSync(autoHummin, 0o755);
	process.env.HUMMIN_BIN = autoHummin;
	const approved = context("allow");
	expect(
		await triggerAutoFold(vault, "auto-worker", { ...approved, agentDir: tempDir("hummin-memory-reviews-") }),
	).toBe(true);
	for (let i = 0; i < 100 && existsSync(join(vault, ".fold-job.json")); i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	expect(existsSync(join(vault, ".fold-job.json"))).toBe(false);
	expect(readFileSync(join(vault, "fold.log"), "utf8")).toContain("spawned");
});

test("markProcessed prunes stamps older than 90 days and keeps fresh ones", () => {
	const memory = tempDir("hummin-memory-state-");
	process.env.HUMMIN_MEMORY_DIR = memory;
	const old = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
	const recent = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
	writeFileSync(
		join(memory, "state.json"),
		JSON.stringify({ processed: { "/old/a.jsonl": old, "/recent/b.jsonl": recent, "/junk/c.jsonl": "not-a-date" } }),
	);
	markProcessed("/new/d.jsonl");
	const state = JSON.parse(readFileSync(join(memory, "state.json"), "utf8"));
	expect(state.processed["/old/a.jsonl"]).toBeUndefined();
	expect(state.processed["/junk/c.jsonl"]).toBeUndefined();
	expect(state.processed["/recent/b.jsonl"]).toBe(recent);
	expect(typeof state.processed["/new/d.jsonl"]).toBe("string");
	// the atomic write leaves no tmp file behind
	expect(existsSync(join(memory, "state.json.tmp"))).toBe(false);
});

test("fold activity is truthful: held emits nothing, exit 0 ends, a non-zero exit fails, shutdown drops the bus", async () => {
	const vault = tempDir("hummin-memory-activity-vault-");
	process.env.HUMMIN_MEMORY_DIR = tempDir("hummin-memory-activity-mem-");
	process.env.HUMMIN_MEMORY_VAULT_DIR = vault;
	mkdirSync(join(vault, "inbox"), { recursive: true });
	writeFileSync(join(vault, "inbox", "lesson-a.md"), "lesson\n");
	const seen: { phase: string; detail?: string }[] = [];
	const shutdown: ((event: unknown, ctx: unknown) => unknown)[] = [];
	const fakePi = {
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
			if (event === "session_shutdown") shutdown.push(handler);
		},
		registerCommand: () => {},
		registerTool: () => {},
		events: { emit: (_channel: string, data: unknown) => seen.push(data as { phase: string }), on: () => () => {} },
	};
	humminMemory(fakePi as unknown as Parameters<typeof humminMemory>[0]);
	const heldCtx = { ...context("block"), agentDir: tempDir("hummin-memory-reviews-") };
	expect(await enqueueFold(vault, "held", heldCtx)).toBe(false);
	expect(seen).toEqual([]);
	const bin = tempDir("hummin-memory-activity-bin-");
	const hummin = join(bin, "hummin");
	writeFileSync(hummin, "#!/bin/sh\necho spawned\n");
	chmodSync(hummin, 0o755);
	process.env.HUMMIN_BIN = hummin;
	const allowCtx = { ...context("allow"), agentDir: tempDir("hummin-memory-reviews-") };
	expect(await enqueueFold(vault, "x".repeat(300), allowCtx)).toBe(true);
	expect(seen[0]).toEqual({ phase: "start", detail: "x".repeat(200) });
	for (let i = 0; i < 100 && seen.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 50));
	expect(seen).toEqual([{ phase: "start", detail: "x".repeat(200) }, { phase: "end" }]);
	// A child that exits non-zero is a failure with its exit code (the worker propagates it).
	writeFileSync(hummin, "#!/bin/sh\nexit 1\n");
	seen.length = 0;
	writeFileSync(join(vault, "inbox", "lesson-b.md"), "lesson\n");
	expect(
		await enqueueFold(vault, "failing", { ...context("allow"), agentDir: tempDir("hummin-memory-reviews-") }),
	).toBe(true);
	for (let i = 0; i < 100 && seen.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 50));
	expect(seen).toEqual([
		{ phase: "start", detail: "failing" },
		{ phase: "failed", detail: "exit 1" },
	]);
	await shutdown[0]?.(
		{ type: "session_shutdown", reason: "quit" },
		{ sessionManager: { getSessionFile: () => undefined } },
	);
	seen.length = 0;
	expect(await enqueueFold(vault, "after", { ...context("block"), agentDir: tempDir("hummin-memory-reviews-") })).toBe(
		false,
	);
	expect(seen).toEqual([]);
});

// CI regression: workers spawned by earlier tests exited late and reported "end" into a bus installed after them.
test("a fold worker reports only to the bus it was spawned under", async () => {
	const vault = tempDir("hummin-memory-bus-vault-");
	process.env.HUMMIN_MEMORY_DIR = tempDir("hummin-memory-bus-mem-");
	process.env.HUMMIN_MEMORY_VAULT_DIR = vault;
	mkdirSync(join(vault, "inbox"), { recursive: true });
	writeFileSync(join(vault, "inbox", "lesson-a.md"), "lesson\n");
	const bin = tempDir("hummin-memory-bus-bin-");
	const hummin = join(bin, "hummin");
	writeFileSync(hummin, "#!/bin/sh\necho spawned\n");
	chmodSync(hummin, 0o755);
	process.env.HUMMIN_BIN = hummin;
	const busPi = (seen: unknown[]) => ({
		on: () => {},
		registerCommand: () => {},
		registerTool: () => {},
		events: { emit: (_channel: string, data: unknown) => seen.push(data), on: () => () => {} },
	});
	const first: unknown[] = [];
	const second: unknown[] = [];
	humminMemory(busPi(first) as unknown as Parameters<typeof humminMemory>[0]);
	expect(await enqueueFold(vault, "first", { ...context("allow"), agentDir: tempDir("hummin-memory-reviews-") })).toBe(
		true,
	);
	humminMemory(busPi(second) as unknown as Parameters<typeof humminMemory>[0]);
	for (let i = 0; i < 100 && existsSync(join(vault, ".fold-job.json")); i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(first).toEqual([{ phase: "start", detail: "first" }]);
	expect(second).toEqual([]);
});

// CI regression: a worker spawned with no bus installed passed `undefined`, which a default
// parameter turned back into whatever bus was current when the worker exited.
test("a fold worker spawned with no bus installed never reports into a later bus", async () => {
	const vault = tempDir("hummin-memory-nobus-vault-");
	process.env.HUMMIN_MEMORY_DIR = tempDir("hummin-memory-nobus-mem-");
	process.env.HUMMIN_MEMORY_VAULT_DIR = vault;
	mkdirSync(join(vault, "inbox"), { recursive: true });
	writeFileSync(join(vault, "inbox", "lesson-a.md"), "lesson\n");
	const bin = tempDir("hummin-memory-nobus-bin-");
	const hummin = join(bin, "hummin");
	writeFileSync(hummin, "#!/bin/sh\necho spawned\n");
	chmodSync(hummin, 0o755);
	process.env.HUMMIN_BIN = hummin;
	const busPi = (seen: unknown[], shutdown: ((event: unknown, ctx: unknown) => unknown)[] = []) => ({
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
			if (event === "session_shutdown") shutdown.push(handler);
		},
		registerCommand: () => {},
		registerTool: () => {},
		events: { emit: (_channel: string, data: unknown) => seen.push(data), on: () => () => {} },
	});
	const shutdown: ((event: unknown, ctx: unknown) => unknown)[] = [];
	humminMemory(busPi([], shutdown) as unknown as Parameters<typeof humminMemory>[0]);
	await shutdown[0]?.(
		{ type: "session_shutdown", reason: "quit" },
		{ sessionManager: { getSessionFile: () => undefined } },
	);
	expect(
		await enqueueFold(vault, "orphan", { ...context("allow"), agentDir: tempDir("hummin-memory-reviews-") }),
	).toBe(true);
	const later: unknown[] = [];
	humminMemory(busPi(later) as unknown as Parameters<typeof humminMemory>[0]);
	for (let i = 0; i < 100 && existsSync(join(vault, ".fold-job.json")); i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(later).toEqual([]);
});
