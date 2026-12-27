import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import monitorExtension from "../extensions/hummin-monitor.ts";
import planExtension from "../extensions/hummin-plan.ts";
import subagentExtension from "../extensions/hummin-subagents.ts";
import { ENV_AGENT_DIR } from "../src/config.ts";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "../src/index.ts";

const cleanups: Array<() => Promise<void>> = [];
const directories: string[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
	for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

function load(extension: (pi: ExtensionAPI) => void) {
	const cwd = mkdtempSync(join(tmpdir(), "hummin-background-"));
	directories.push(cwd);
	vi.stubEnv(ENV_AGENT_DIR, cwd);
	// Background shell spawns now pass the shared gate (lib/shell-gate.ts);
	// keep these tests hermetic by disabling the laya read.
	vi.stubEnv("HUMMIN_LAYA_GATE", "off");
	const tools = new Map<string, ToolDefinition>();
	const sendMessage = vi.fn();
	let shutdown = async () => {};
	extension({
		registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
		sendMessage,
		on: (name: string, handler: () => Promise<void>) => {
			if (name === "session_shutdown") shutdown = handler;
		},
	} as unknown as ExtensionAPI);
	cleanups.push(() => shutdown());
	const ctx = {
		cwd,
		isProjectTrusted: () => true,
		hasPendingMessages: () => false,
		sessionManager: { getBranch: () => [] },
		modelRegistry: {
			getAvailable: () => [
				{ provider: "fleet-host", id: "Org/Model", reasoning: true, thinkingLevelMap: { high: "high" } },
			],
		},
	} as unknown as ExtensionToolContext;
	return { cwd, tools, sendMessage, ctx, shutdown: () => shutdown() };
}

it("delivers a monitor's filtered final output and completion without polling", async () => {
	const { tools, ctx, sendMessage } = load(monitorExtension);
	const result = await tools
		.get("monitor")!
		.execute(
			"watch",
			{ action: "start", command: "printf 'info ignored\nERROR found\n'", match: "ERROR" },
			undefined,
			undefined,
			ctx,
		);
	expect(result.details).toHaveProperty("monitorId");
	await expect.poll(() => sendMessage.mock.calls.length).toBe(2);
	expect(sendMessage.mock.calls[0][0].content).toContain("ERROR found");
	expect(sendMessage.mock.calls[0][0].content).not.toContain("info ignored");
	expect(sendMessage.mock.calls[1][0].content).toContain("completed");
	// Output and completion must wake an idle agent (triggerTurn), not just
	// append to history; otherwise the model sits stuck until the next user
	// message. followUp keeps mid-turn delivery queued, not steering.
	for (const call of sendMessage.mock.calls) {
		expect(call[1]).toMatchObject({ triggerTurn: true, deliverAs: "followUp" });
	}
});

it("wakes the agent with the full output when a background exec completes", async () => {
	const { tools, ctx, sendMessage } = load(monitorExtension);
	await tools.get("exec")!.execute("run", { command: "echo exec-done" }, undefined, undefined, ctx);
	await expect.poll(() => sendMessage.mock.calls.length).toBe(1);
	expect(sendMessage.mock.calls[0][0].content).toContain("exec-done");
	expect(sendMessage.mock.calls[0][0].content).toContain("completed");
	expect(sendMessage.mock.calls[0][1]).toMatchObject({ triggerTurn: true, deliverAs: "followUp" });
});

it("routes an actual child tool invocation and delivers its captured completion", async () => {
	const { cwd, tools, ctx, sendMessage } = load(subagentExtension);
	const binary = join(cwd, "hummin");
	writeFileSync(
		binary,
		`#!${process.execPath}\nconsole.log(JSON.stringify({args:process.argv.slice(2),memory:process.env.HUMMIN_MEMORY}));\n`,
	);
	chmodSync(binary, 0o755);
	// Children resolve the CLI through lib/hummin-bin.ts (running-entry replay
	// by default); the mock is pinned via HUMMIN_BIN, not PATH.
	vi.stubEnv("HUMMIN_BIN", binary);
	const result = await tools
		.get("task")!
		.execute(
			"child",
			{ prompt: "test", model: "fleet-host/Org/Model", thinking: "high", background: true },
			undefined,
			undefined,
			ctx,
		);
	expect(result.details).toHaveProperty("taskId");
	await expect.poll(() => sendMessage.mock.calls.length).toBe(1);
	const content = sendMessage.mock.calls[0][0].content;
	expect(content).toContain('"--provider","fleet-host","--model","Org/Model"');
	expect(content).toContain('"--thinking","high"');
	expect(content).toContain('"memory":"0"');
});

it("prevents a child launch when the requested thinking configuration is unavailable", async () => {
	const { tools, ctx } = load(subagentExtension);
	await expect(
		tools
			.get("task")!
			.execute(
				"unsupported",
				{ prompt: "test", model: "fleet-host/Org/Model", thinking: "xhigh" },
				undefined,
				undefined,
				ctx,
			),
	).rejects.toThrow(/does not support thinking "xhigh"\. Supported: off, minimal, low, medium, high\./);
});

it("refuses to swap an offline model the user named until the user answers", async () => {
	const { cwd, tools, ctx } = load(subagentExtension);
	const binary = join(cwd, "hummin");
	writeFileSync(binary, `#!${process.execPath}\nconsole.log("child ran");\n`);
	chmodSync(binary, 0o755);
	vi.stubEnv("HUMMIN_BIN", binary);
	const online = ctx.modelRegistry.getAvailable();
	const frost = {
		provider: "llamacpp-pi",
		id: "Frost-4B-Q4_0.gguf",
		name: "Frost-4B-Q4_0.gguf [Pi]",
		humminHost: "pi",
		humminOffline: true,
	};
	const said = ["Use Frost to list the files"];
	const session = {
		...ctx,
		modelRegistry: { getAvailable: () => [...online, frost] },
		sessionManager: { getBranch: () => said.map((content) => ({ message: { role: "user", content } })) },
	} as unknown as ExtensionToolContext;
	const run = () =>
		tools
			.get("task")!
			.execute("swap", { prompt: "list", model: "fleet-host/Org/Model" }, undefined, undefined, session);
	await expect(run()).rejects.toThrow(/The user named frost, which is offline/);
	await expect(run()).rejects.toThrow(/Do not retry with another model/);
	said.push("then use any other model instead of Frost");
	expect(JSON.stringify(await run())).toContain("child ran");
});

it("does not send completion messages into a replacement session after shutdown", async () => {
	const { cwd, tools, ctx, sendMessage, shutdown } = load(monitorExtension);
	const script = join(cwd, "wait.mjs");
	writeFileSync(script, "setInterval(() => {}, 100);");
	await tools
		.get("monitor")!
		.execute(
			"watch",
			{ action: "start", command: `exec '${process.execPath}' '${script}'` },
			undefined,
			undefined,
			ctx,
		);
	await shutdown();
	expect(sendMessage).not.toHaveBeenCalled();
});

it("blocks background launches in plan mode while allowing monitor inspection and cancellation", async () => {
	let check: ((event: { toolName: string; input: Record<string, unknown> }) => Promise<unknown>) | undefined;
	let start: ((event: unknown, ctx: unknown) => Promise<void>) | undefined;
	planExtension({
		on: (name: string, handler: unknown) => {
			if (name === "tool_call") check = handler as typeof check;
			if (name === "session_start") start = handler as typeof start;
		},
		appendEntry: vi.fn(),
		registerCommand: vi.fn(),
	} as unknown as ExtensionAPI);
	await start!(null, {
		sessionManager: {
			getBranch: () => [{ type: "custom", customType: "hummin-plan-mode", data: { enabled: true } }],
		},
	});
	expect(await check!({ toolName: "task", input: {} })).toMatchObject({ block: true });
	expect(await check!({ toolName: "monitor", input: { action: "start" } })).toMatchObject({ block: true });
	expect(await check!({ toolName: "monitor", input: { action: "stop" } })).toBeUndefined();
	expect(await check!({ toolName: "monitor", input: { action: "status" } })).toBeUndefined();
	// Background shells and scheduled runs are write paths too.
	expect(await check!({ toolName: "exec", input: { command: "echo hi" } })).toMatchObject({ block: true });
	expect(await check!({ toolName: "cron_create", input: {} })).toMatchObject({ block: true });
});
