import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MonitorBuffer } from "../extensions/hummin-monitor.ts";
import {
	childPromptFlags,
	defaultTaskModel,
	resolveTaskModel,
	taskModelsNote,
} from "../extensions/hummin-subagents.ts";
import { swappedOfflineModel } from "../extensions/lib/child-dispatch-review.ts";
import { ProcessManager } from "../extensions/lib/processes.ts";

const directories: string[] = [];
const managers: ProcessManager[] = [];
function fixture(source: string) {
	const cwd = mkdtempSync(join(tmpdir(), "hummin-process-"));
	directories.push(cwd);
	const script = join(cwd, "child.mjs");
	writeFileSync(script, source);
	const manager = new ProcessManager(join(cwd, "logs"), "task");
	managers.push(manager);
	return {
		manager,
		options: { command: process.execPath, args: [script], cwd, kind: "task", label: "test", timeoutMs: 5000 },
	};
}
afterEach(async () => {
	await Promise.all(managers.splice(0).map((manager) => manager.close()));
	for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("owned child processes", () => {
	it("captures stdout and stderr and disables recursive memory", async () => {
		const { manager, options } = fixture('console.log(process.env.HUMMIN_MEMORY); console.error("stderr");');
		const job = manager.start(options);
		await job.done;
		expect(job.state).toBe("completed");
		expect(readFileSync(job.logFile, "utf8")).toContain("0\n");
		expect(job.output).toContain("stderr");
	});
	it("settles a failed spawn and can run another task", async () => {
		const { manager, options } = fixture('console.log("ok");');
		const failed = manager.start({ ...options, command: join(options.cwd, "absent") });
		await failed.done;
		expect(failed.state).toBe("failed");
		expect(failed.error).toContain("ENOENT");
		const next = manager.start(options);
		await next.done;
		expect(next.state).toBe("completed");
	});
	it("cancels only the requested child and preserves final output", async () => {
		const { manager, options } = fixture('console.log("ready"); setInterval(() => {}, 100);');
		const one = manager.start(options);
		const two = manager.start(options);
		await expect.poll(() => one.output).toContain("ready");
		one.stop();
		await one.done;
		expect(one.state).toBe("cancelled");
		expect(two.state).toBe("running");
	});
	it("times out and escalates a child that ignores TERM", async () => {
		const { manager, options } = fixture(
			'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 100);',
		);
		const job = manager.start({ ...options, timeoutMs: 400 });
		await job.done;
		expect(job.state).toBe("timed_out");
	});
	it("aborts running work and rejects already aborted work", async () => {
		const { manager, options } = fixture("setInterval(() => {}, 100);");
		const controller = new AbortController();
		const job = manager.start({ ...options, signal: controller.signal });
		controller.abort();
		await job.done;
		expect(job.state).toBe("cancelled");
		expect(() => manager.start({ ...options, signal: controller.signal })).toThrow();
	});
	it("drains large output while bounding retained data", async () => {
		const { manager, options } = fixture('process.stdout.write("x".repeat(2 * 1024 * 1024));');
		const job = manager.start(options);
		await job.done;
		expect(job.state).toBe("completed");
		expect(job.output.length).toBe(8000);
		expect(readFileSync(job.logFile).length).toBe(1024 * 1024);
	});
});

describe("monitor batches", () => {
	it("handles split lines, literal filters, duplicate suppression and final fragments", () => {
		const buffer = new MonitorBuffer("error");
		buffer.push("ok\nerr");
		buffer.push("or A\nerror A\nerror B");
		expect(buffer.flush()).toBe("error A");
		expect(buffer.flush(true)).toBe("error B");
		expect(buffer.flush()).toBe("");
	});
	it("bounds noisy output", () => {
		const buffer = new MonitorBuffer();
		buffer.push(Array.from({ length: 1000 }, (_, i) => `${i} ${"x".repeat(1000)}\n`).join(""));
		expect(buffer.flush().length).toBeLessThan(4100);
	});
	it("treats carriage returns as line overwrites instead of garbage fragments", () => {
		// `gh run watch`-style spinner: frames separated by \r, no \n yet.
		const buffer = new MonitorBuffer();
		buffer.push("Refreshing status\r*    \r*\u00b7   \r*  \u00b7  ");
		buffer.push("\r*   \u00b7 \r\n");
		expect(buffer.flush()).toBe("*   \u00b7 ");
		// A redrawing progress bar whose final frame repeats is suppressed again.
		buffer.push("done 3/3\n");
		buffer.push("done 3/3\n");
		expect(buffer.flush()).toBe("done 3/3");
	});
	it("re-queues flushed text after a failed delivery, preserving order", () => {
		const buffer = new MonitorBuffer();
		buffer.push("first\nsecond\nthird\n");
		const text = buffer.flush();
		expect(text).toBe("first\nsecond\nthird");
		buffer.unshift(text);
		buffer.push("fourth\n");
		expect(buffer.flush()).toBe("first\nsecond\nthird\nfourth");
	});
});

describe("subagent model routing", () => {
	const models = [
		{ provider: "llamacpp-first-9000", id: "offline", humminHost: "first", humminOffline: true },
		{ provider: "llamacpp-second-9000", id: "Org/Model", humminHost: "second", humminOffline: false },
		{ provider: "zai", id: "glm-5.3-flash" },
		{
			provider: "llamacpp-pi hq-9994",
			id: "frog-4b",
			name: "Frog 4B [Pi HQ]",
			humminHost: "pi hq",
			humminOffline: false,
		},
	];
	const ctx = { modelRegistry: { getAvailable: () => models } } as unknown as Parameters<typeof resolveTaskModel>[1];
	it("chooses the first online fleet entry and preserves exact IDs", () => {
		expect(resolveTaskModel("local", ctx)).toBe(models[1]);
		expect(resolveTaskModel("llamacpp-second-9000/Org/Model", ctx)).toBe(models[1]);
		expect(resolveTaskModel(undefined, ctx)).toBe(models[2]);
	});
	it.each(["llamacpp-pi hq-9994/frog-4b", "llamacpp-pi-hq-9994/frog-4b", "llamacpp-pi_HQ-9994:Frog-4B"])(
		"resolves a spaced fleet provider written as %s",
		(requested) => {
			expect(resolveTaskModel(requested, ctx)).toBe(models[3]);
		},
	);
	it("prefers an exact name over a loose match", () => {
		const twins = [
			{ provider: "llamacpp-pi hq-1", id: "m", humminHost: "pi hq" },
			{ provider: "llamacpp-pi-hq-1", id: "m", humminHost: "pi-hq" },
		];
		const twinCtx = { modelRegistry: { getAvailable: () => twins } } as unknown as typeof ctx;
		expect(resolveTaskModel("llamacpp-pi-hq-1/m", twinCtx)).toBe(twins[1]);
	});
	it("never picks a decision model, which cannot write text", () => {
		const clef = { provider: "llamacpp-nas-9980", id: "clef-2", humminHost: "nas", humminOffline: false };
		const clefCtx = { modelRegistry: { getAvailable: () => [clef, ...models] } } as unknown as typeof ctx;
		expect(resolveTaskModel("local", clefCtx)).toBe(models[1]);
		expect(() => resolveTaskModel("llamacpp-nas-9980/clef-2", clefCtx)).toThrow("Unknown child model");
	});
	it.each([
		["a fleet parent", 1, "llamacpp-second-9000/Org/Model"],
		["a cloud parent", 2, undefined],
	])("defaults the child model for %s", (_name, parent, expected) => {
		expect(defaultTaskModel(models[parent] as unknown as Parameters<typeof defaultTaskModel>[0])).toBe(expected);
	});
	it("tells the parent the online fleet models and the default", () => {
		const note = taskModelsNote({ ...ctx, model: models[3] } as unknown as Parameters<typeof taskModelsNote>[0]);
		expect(note).toContain('"llamacpp-pi hq-9994/frog-4b" = Frog 4B [Pi HQ]');
		expect(note).toContain('Without a model, the child runs on "llamacpp-pi hq-9994/frog-4b"');
		expect(note).not.toContain('offline"');
	});
	it("lists the usable models when the name is unknown", () => {
		expect(() => resolveTaskModel("rennberry-frog", ctx)).toThrow(
			'Unknown child model "rennberry-frog". Pass one of the quoted values as model, spaces included:\nFleet, online:\n"llamacpp-second-9000/Org/Model"\n"llamacpp-pi hq-9994/frog-4b" = Frog 4B [Pi HQ]\n\nCloud:\n"fast"\n"zai/glm-5.3-flash"\n\nFleet, offline (only the user can start these):\noffline (first)',
		);
	});
	it.each([
		["a small fleet model", { humminHost: "pi", contextWindow: 32768 }, undefined, "read,bash,edit,write,grep"],
		["a large fleet model", { humminHost: "nas", contextWindow: 262144 }, undefined, undefined],
		["a small cloud model", { contextWindow: 32768 }, undefined, undefined],
		["a small fleet model that asks for all", { humminHost: "pi", contextWindow: 32768 }, "all", undefined],
		["a named tool list", { contextWindow: 262144 }, "read, grep", "read, grep"],
	])("sizes the child prompt for %s", (_name, model, tools, expected) => {
		const flags = childPromptFlags(model as unknown as Parameters<typeof childPromptFlags>[0], tools);
		expect(flags).toEqual(expected ? ["--tools", expected, "--no-skills", "--no-context-files", "--no-mcp"] : []);
	});
	it.each([
		["a named offline model", "Use Frost to list the files", "openfrognano-4b", "frost-cyber-mini-uncensored"],
		["a full name written with spaces", "ask cyber ornith.", "openfrognano-4b", "cyber-ornith"],
		["a name with a version", "use Qwen3.8 for this", "openfrognano-4b", "qwen3.8"],
		["the model the user named", "use OpenFrogNano, not Frost", "openfrognano-4b", undefined],
		["no named model", "list the files, it is frosty", "openfrognano-4b", undefined],
		["a word that starts several names", "run a cyber check", "openfrognano-4b", undefined],
		["a model that is online on another host", "use Muse", "openfrognano-4b", undefined],
		["a cloud model with the name of an offline one", "use GLM", "glm-5.3-flash", undefined],
	])("finds a swapped offline model for %s", (_name, text, chosen, expected) => {
		const entry = (id: string, host: string, humminOffline: boolean) => ({
			provider: `llamacpp-${host}`,
			id,
			name: `${id} [${host}]${humminOffline ? " (offline - start from menubar)" : ""}`,
			humminHost: host,
			humminOffline,
		});
		const fleet = [
			{ provider: "zai", id: "glm-5.3-flash", name: "GLM-5.3-Flash" },
			entry("FrostWolfAI_Frost-Cyber-Mini-Uncensored-v1.1-Q4_0.gguf", "Pi HQ", true),
			entry("cyber-frost-35b", "NAS", true),
			entry("Cyber-Ornith-1.5-9B-OBLITERATED.i1-Q4_0.gguf", "Pi HQ", true),
			entry("Qwen3.8-4B-Distill.i1-Q4_0.gguf", "Pi HQ", true),
			entry("glm-5.3-flash-coder-rco", "Mac", true),
			entry("muse-glimmer-30b", "Mac", true),
			entry("muse-glimmer-30b", "NAS", false),
			entry("openfrognano-4b", "Pi HQ", false),
		];
		const fleetCtx = { modelRegistry: { getAvailable: () => fleet } } as unknown as typeof ctx;
		const model = fleet.find((candidate) => candidate.id === chosen) as unknown as Parameters<
			typeof swappedOfflineModel
		>[1];
		expect(swappedOfflineModel(text, model, fleetCtx)).toBe(expected);
	});
	it("rejects unknown and offline models", () => {
		expect(() => resolveTaskModel("hummin", ctx)).toThrow();
		expect(() => resolveTaskModel("llamacpp-first-9000/offline", ctx)).toThrow("offline");
	});
});
