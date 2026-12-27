/** Bounded child sessions with fleet-aware models and captured output. */
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { Component, KeybindingsManager, TUI } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	adoptRunningJobs,
	allProcessJobs,
	type BackgroundJobRow,
	describeAllProcesses,
	describeJob,
	describeJobStatus,
	findProcessJob,
	jobRows,
	jobTail,
	type ProcessJob,
	formatDuration,
	migrationChoice,
	ProcessManager,
	refreshBackgroundStatus,
	stateGlyph,
	backgroundPanelAction,
	dismissProcessJob,
} from "./lib/processes.ts";
import {
	describeChildModels,
	offlineFleetModels,
	onlineFleetModels,
	prepareChildDispatch,
	resolveChildModel,
	swappedOfflineModel,
	type ThinkingLevel,
	unknownChildModelReason,
} from "./lib/child-dispatch-review.ts";
import { extractUserTexts } from "./lib/ask-gate.ts";
import { ACCEPT_REPORT_MAX_CHARS, acceptanceNote, childAcceptanceCheck } from "./lib/child-acceptance.ts";
import { humminArgv } from "./lib/hummin-bin.ts";
import { lessonsForChildBrief } from "./hummin-memory.ts";

export function resolveTaskModel(requested: string | undefined, ctx: Pick<ExtensionContext, "modelRegistry">): Model<Api> {
	const model = resolveChildModel(requested, ctx);
	if (!model) throw new Error(unknownChildModelReason(requested, ctx));
	return model as Model<Api>;
}

const TASK_MODELS_MESSAGE = "hummin-task-models";

/** What a task runs on when the caller names no model: a fleet parent's own model, else "fast". */
export function defaultTaskModel(parent: Model<Api> | undefined): string | undefined {
	return parent && "humminHost" in parent ? `${parent.provider}/${parent.id}` : undefined;
}

/** First-turn note that tells the parent which model values task accepts, so it never has to guess one. */
export function taskModelsNote(ctx: Pick<ExtensionContext, "modelRegistry" | "model">): string {
	const fleet = onlineFleetModels(ctx);
	const offline = offlineFleetModels(ctx);
	return [
		"Models for the task tool (subagents). Pass the quoted value as `model`, spaces included:",
		...(fleet.length ? fleet : ["no fleet model is online"]),
		'"fast" = the cloud default',
		`Without a model, the child runs on ${JSON.stringify(defaultTaskModel(ctx.model) ?? "fast")}. Leave thinking out unless the user asks for a level.`,
		...(offline.length ? [`Offline, cannot be used until the user starts them: ${offline.join("; ")}.`] : []),
		"When the user names a model or host, use exactly that one. If it is offline, tell the user and stop: never run the task on another model or host instead. These lists are from the start of the session; task_models gives the current ones.",
	].join("\n");
}

const LEAN_TOOLS = "read,bash,edit,write,grep";
// The full tool set, skills and context files are about 20,000 tokens: small local servers time out reading them.
const LEAN_CONTEXT_WINDOW = 100_000;

/** CLI flags that size a child's prompt: a short tool list for small fleet models or when the caller names tools. */
export function childPromptFlags(model: Model<Api>, tools: string | undefined): string[] {
	const requested = tools?.trim();
	if (requested === "all") return [];
	const small = "humminHost" in model && model.contextWindow < LEAN_CONTEXT_WINDOW;
	if (!requested && !small) return [];
	return ["--tools", requested || LEAN_TOOLS, "--no-skills", "--no-context-files", "--no-mcp"];
}

// ============================================================================
// Row shaping helpers (pure; unit-tested in test/hummin-subagents-render.test.ts)
// ============================================================================

/** Collapse a prompt to the single-line label shown on task rows. */
export function promptLabel(prompt: string, max = 72): string {
	const summary = prompt.replace(/\s+/g, " ").trim();
	if (!summary) return "(empty prompt)";
	return summary.length > max ? `${summary.slice(0, max)}…` : summary;
}

/** Detail section of a task row: quoted prompt label plus model id. */
export function taskCallDetail(prompt: string, model: string): string {
	return `"${promptLabel(prompt)}" · ${model}`;
}

/**
 * Collapsed one-line row: padded label + detail trimmed to the remaining
 * width, with a suffix that is always kept visible (bash renderer pattern).
 */
export function buildCollapsedRow(width: number, label: string, detail: string, suffix: string): string {
	// Two spaces after the label, matching the built-in tool call rows (Bash,
	// Read, ...) so extension rows align with them instead of carrying their
	// own fixed-width label padding.
	const prefixWidth = visibleWidth(label) + 2;
	const budget = Math.max(0, width - prefixWidth - visibleWidth(suffix));
	return `${label}  ${truncateToWidth(detail, budget, "…")}${suffix}`;
}

/** Structured info carried by hummin-task completion messages. */
export interface TaskCompletionInfo {
	label: string;
	model: string;
	state: string;
	exitCode: number | null;
	durationMs: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** Parse "2m14s"/"45s"/"1h3m5s" durations from describeJob fallback text. */
export function parseDuration(text: string): number | null {
	const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text.trim());
	if (!match) return null;
	const [, h, m, s] = match;
	if (h === null && m === null && s === null) return null;
	return Number(h ?? 0) * 3_600_000 + Number(m ?? 0) * 60_000 + Number(s ?? 0) * 1000;
}

/**
 * Build completion info from the message details object, falling back to
 * parsing the describeJob() text so older messages still render structured
 * info. Text form: `task <id> · <label> · <state> (exit N, <duration>)`.
 */
export function parseTaskCompletion(content: string, details?: unknown): TaskCompletionInfo {
	if (isRecord(details) && typeof details.label === "string" && typeof details.model === "string") {
		return {
			label: details.label,
			model: details.model,
			state: typeof details.state === "string" ? details.state : "completed",
			exitCode: typeof details.exitCode === "number" ? details.exitCode : null,
			durationMs: typeof details.durationMs === "number" ? details.durationMs : null,
		};
	}
	const firstLine = content.split("\n")[0] ?? "";
	const label = /· (.*?) · (?:running|completed|failed|cancelled|timed_out)/.exec(firstLine)?.[1] ?? firstLine;
	const state = /· (running|completed|failed|cancelled|timed_out)/.exec(firstLine)?.[1] ?? "completed";
	const paren = /\((.*)\)$/.exec(firstLine)?.[1] ?? "";
	const exit = /exit (-?\d+|none)/.exec(paren)?.[1];
	const duration = /,\s*(\S+)$/.exec(paren)?.[1];
	return {
		label,
		model: "",
		state,
		exitCode: exit === undefined || exit === "none" ? null : Number(exit),
		durationMs: duration ? parseDuration(duration) : null,
	};
}

/** Structured info parsed from hummin-monitor notification text. */
export interface MonitorNoticeInfo {
	id: string;
	kind: "output" | "lifecycle";
	lines: number | null;
	state: string | null;
	exitCode: number | null;
	/** Short detail for the collapsed row: command match/summary or state. */
	detail: string;
}

/**
 * Parse monitor messages. Text forms: `Monitor <id> output (untrusted
 * command data):\n<lines>` and `Monitor <id>: <state> (exit N) ...`.
 */
export function parseMonitorNotice(content: string): MonitorNoticeInfo {
	const output = /^Monitor (\S+) output \(untrusted command data\):\n?/.exec(content);
	if (output) {
		const rest = content.slice(output[0].length);
		const lines = rest ? rest.split("\n").length : 0;
		return { id: output[1], kind: "output", lines, state: null, exitCode: null, detail: output[1] };
	}
	const lifecycle = /^Monitor (\S+): (running|completed|failed|cancelled|timed_out)(?: \(exit (-?\d+|none)\))?/.exec(
		content,
	);
	if (lifecycle) {
		return {
			id: lifecycle[1],
			kind: "lifecycle",
			lines: null,
			state: lifecycle[2],
			exitCode: lifecycle[3] === undefined || lifecycle[3] === "none" ? null : Number(lifecycle[3]),
			detail: `${lifecycle[2]} (exit ${lifecycle[3] ?? "none"})`,
		};
	}
	return { id: "?", kind: "lifecycle", lines: null, state: null, exitCode: null, detail: content.split("\n")[0] ?? "" };
}

// ============================================================================
// Task result composition (pure; unit-tested in test/hummin-subagents-report.test.ts)
// ============================================================================

/** Max chars of child output included in a task result. */
export const TASK_REPORT_MAX_CHARS = 8000;

/**
 * Bounded tail of a finished child's captured output. `hummin -p` (print
 * mode) writes exactly the final assistant message to stdout and redirects
 * every incidental write to stderr, so the tail carries the child's final
 * report. Head-truncated with an explicit notice; the full stream stays on
 * disk at the job's log file.
 */
export function childReportExcerpt(output: string, logFile: string, maxChars = TASK_REPORT_MAX_CHARS): string {
	const text = output.replace(/\s+$/, "");
	if (text.length <= maxChars) return text;
	return `[truncated, showing the last ${maxChars} of ${text.length} chars; full output: ${logFile}]\n${text.slice(text.length - maxChars)}`;
}

/**
 * Compose a child prompt with an inherited-lessons block prepended. Pure; the
 * lessons come from lessonsForChildBrief() and are already bounded there.
 */
export function withInheritedLessons(prompt: string, lessons: string | null): string {
	if (!lessons) return prompt;
	return `Context inherited from the parent session (may or may not be relevant):\n${lessons}\n\n---\n\n${prompt}`;
}

// ============================================================================
// Personas and chaining (pure; unit-tested in test/hummin-subagents-personas.test.ts)
// ============================================================================

/** Persona names follow the shared handle rules: no dots, no slashes, so the
 * name is always a single safe path component. */
export const PERSONA_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/** The placeholder replaced by the referenced task's final report when a
 * chained task runs. */
export const PREVIOUS_PLACEHOLDER = "{previous}";

/** Pure: replace every {previous} occurrence with the prior task's report. */
export function interpolatePrevious(prompt: string, previous: string): string {
	return prompt.split(PREVIOUS_PLACEHOLDER).join(previous);
}

/** Pure: compose the persona block prepended to a child brief. An empty or
 * whitespace persona body composes nothing (the brief runs as-is). */
export function composePersonaPrompt(name: string, body: string, prompt: string): string {
	const trimmed = body.trim();
	if (!trimmed) return prompt;
	return `You are operating as the persona "${name}". These are its standing instructions for every task:\n\n${trimmed}\n\n---\n\n${prompt}`;
}

/**
 * Collapsible notice component for custom messages. Custom message renderers
 * are rebuilt with `options.expanded` whenever the transcript toggles output
 * expansion, so they CAN participate in expand/collapse; default is collapsed
 * to a single shaped row and the full report is shown when expanded.
 */
class NoticeComponent implements Component {
	expanded = false;
	private readonly collapsedLine: (width: number) => string;
	private readonly body: Text | undefined;

	constructor(collapsedLine: (width: number) => string, bodyText: string | undefined) {
		this.collapsedLine = collapsedLine;
		this.body = bodyText ? new Text(bodyText, 0, 0) : undefined;
	}

	render(width: number): readonly string[] {
		if (this.expanded && this.body) return this.body.render(width);
		return [this.collapsedLine(width)];
	}

	invalidate(): void {
		this.body?.invalidate();
	}
}

function messageText(message: { content: string | Array<{ type: string; text?: string }> }): string {
	if (typeof message.content === "string") return message.content;
	return message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text ?? "")
		.join("\n");
}

/** Last 30 lines of a job's output, preferring the on-disk log. */
const tailText = jobTail;

/** Full captured output of a job: the on-disk log (stdout and stderr,
 * capped at 1MB by ProcessManager), falling back to the in-memory tail. */
function jobOutput(job: ProcessJob): string {
	try {
		return readFileSync(job.logFile, "utf8");
	} catch {
		// Log may not exist yet; fall back to captured output.
		return job.output;
	}
}

/** Status header identical to describeJob() minus the captured-output
 * section: task results append the report separately, bounded and labeled. */
function taskStatusHeader(job: ProcessJob): string {
	const parts = [describeJobStatus(job), `log: ${job.logFile}`];
	if (job.error) parts.push(`error: ${job.error}`);
	return parts.join("\n");
}

/**
 * Text for task tool results and completion messages. Finished jobs append
 * the child's bounded final report (the tail of its captured output, which
 * in print mode is the final assistant message); running jobs keep the live
 * describeJob() shape. Never throws: an unreadable log falls back to the
 * in-memory output, then to the bare status header.
 */
export function taskResultText(job: ProcessJob, reportExcerpt?: string): string {
	if (job.state === "running") return describeJob(job);
	const header = taskStatusHeader(job);
	try {
		const report = reportExcerpt ?? childReportExcerpt(jobOutput(job), job.logFile);
		return report ? `${header}\n\nChild final report (tail of captured output):\n${report}` : header;
	} catch {
		return describeJob(job);
	}
}

/**
 * Advisory acceptance suffix for a finished child's result text: one sys1
 * read at exit, attached as a note line. Completed jobs only (a failed
 * child's isError already carries the signal); every no-op outcome appends
 * nothing. The read is bounded by ACCEPT_READ_TIMEOUT_MS (tighter than the
 * dispatch timeout: this is an advisory, not a gate). `reportExcerpt` lets a
 * caller that already read the job log pass it through instead of re-reading;
 * `opts.read` is the test seam for the engine read. Exported for tests.
 */
export async function acceptanceSuffix(
	job: ProcessJob,
	what: string,
	cwd: string,
	reportExcerpt?: string,
	opts?: { read?: (state: string, name: string, instructions: string) => Promise<{ noul: number } | null> },
): Promise<string> {
	if (job.state !== "completed") return "";
	const p = await childAcceptanceCheck({
		what,
		report: reportExcerpt ?? childReportExcerpt(jobOutput(job), job.logFile, ACCEPT_REPORT_MAX_CHARS),
		cwd,
		read: opts?.read,
	});
	return p === undefined ? "" : `\n\n${acceptanceNote(p)}`;
}

/** Live list of background jobs; refreshes on a 2s interval while open. */
class BackgroundPanelComponent {
	private selected = 0;
	private timer: NodeJS.Timeout;
	private rows: BackgroundJobRow[] = [];
	private refreshing = false;
	private disposed = false;
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly kb: KeybindingsManager;
	private readonly done: (row?: BackgroundJobRow) => void;

	constructor(tui: TUI, theme: Theme, kb: KeybindingsManager, done: (row?: BackgroundJobRow) => void) {
		this.tui = tui;
		this.theme = theme;
		this.kb = kb;
		this.done = done;
		this.timer = setInterval(() => void this.refresh(), 2000);
		void this.refresh();
	}

	dispose(): void {
		this.disposed = true;
		clearInterval(this.timer);
	}

	invalidate(): void {}

	private async refresh(): Promise<void> {
		if (this.refreshing || this.disposed) return;
		this.refreshing = true;
		this.rows = jobRows(allProcessJobs());
		this.refreshing = false;
		if (this.disposed) return;
		if (this.selected >= this.rows.length) this.selected = Math.max(0, this.rows.length - 1);
		this.tui.requestRender();
	}

	handleInput(data: string): void {
		if (this.kb.matches(data, "tui.select.cancel")) {
			this.done();
			return;
		}
		if (this.kb.matches(data, "tui.select.up"))
			this.selected = (this.selected + this.rows.length - 1) % Math.max(1, this.rows.length);
		else if (this.kb.matches(data, "tui.select.down"))
			this.selected = (this.selected + 1) % Math.max(1, this.rows.length);
		else if (this.kb.matches(data, "tui.select.confirm")) {
			if (this.rows[this.selected]) this.done(this.rows[this.selected]);
			return;
		}
		else if (this.kb.matches(data, "app.background.stopOrRemove")) {
			const row = this.rows[this.selected];
			const job = row ? findProcessJob(row.id) : undefined;
			const action = backgroundPanelAction(job);
			if (action === "stop" && job) {
				job.stop();
			} else if (action === "remove" && job) {
				dismissProcessJob(row.id);
			}
			void this.refresh();
			return;
		}
		this.tui.requestRender();
	}

	render(width: number): string[] {
		const running = this.rows.filter((row) => row.state === "running").length;
		const title = `Background · ${running} running, ${this.rows.length} total`;
		const lines = [`  ${this.theme.fg("accent", this.theme.bold(title))}`, ""];
		if (this.rows.length === 0) lines.push(`  ${this.theme.fg("dim", "No background processes")}`);
		for (const [index, row] of this.rows.entries()) {
			const color =
				row.state === "running" ? "accent" : row.state === "completed" ? "success" : "error";
			const glyph = this.theme.fg(color, row.glyph);
			const line = `  ${index === this.selected ? this.theme.fg("accent", "▸") : " "}${glyph} ${row.kind.padEnd(8)} ${row.duration}  ${row.label}  ·  ${row.logFile}`;
			lines.push(truncateToWidth(line, width));
		}
		lines.push("", `  ${this.theme.fg("dim", "↑/↓ select · Enter actions · ctrl+x stop/remove · Escape close · auto-refreshes")}`);
		return lines;
	}
}

/** Prompt/model metadata per background task, keyed by job id.
 *
 * Lives on `globalThis` (extension modules are re-evaluated per session switch)
 * so an adopted task can rebuild its completion message in the new session.
 */
interface TaskMeta {
	what: string;
	model: string;
	/** The child's working directory, for the acceptance read's engine
	 * resolution. */
	cwd: string;
}
const TASK_META_KEY = Symbol.for("hummin.subagent.tasks");
const taskMeta = ((globalThis as Record<symbol, unknown>)[TASK_META_KEY] ??= new Map<string, TaskMeta>()) as Map<
	string,
	TaskMeta
>;

/**
 * Persona body for a named brief: project `.hummin/agents/<name>.md` first
 * (trust-gated like project hooks and rules), then the global
 * `<agentDir>/agents/<name>.md`. Throws with an actionable message when the
 * name is malformed or no file resolves.
 */
export function resolvePersonaBody(name: string, opts: { projectTrusted: boolean; cwd: string; agentDir: string }): string {
	if (!PERSONA_NAME_RE.test(name)) {
		throw new Error("persona must be 1-64 chars: letters, digits, '-', '_', starting with a letter or digit");
	}
	const candidates = [
		...(opts.projectTrusted ? [join(opts.cwd, ".hummin", "agents", `${name}.md`)] : []),
		join(opts.agentDir, "agents", `${name}.md`),
	];
	for (const candidate of candidates) {
		try {
			const body = readFileSync(candidate, "utf8").trim();
			if (body) return body;
		} catch {
			// missing or unreadable persona file: try the next location
		}
	}
	throw new Error(`Unknown persona: ${name} (looked in .hummin/agents/ and ${join(opts.agentDir, "agents")})`);
}

/**
 * Prepend inherited lessons to a child brief when enabled. The tool schema
 * decides opt-in/out; this only guards the parent-side memory switch and
 * never fails the dispatch: any error falls back to the bare prompt.
 */
async function resolveChildPrompt(prompt: string, inherit: "lessons" | "none" | undefined): Promise<string> {
	if ((inherit ?? "lessons") === "none" || process.env.HUMMIN_MEMORY === "0") return prompt;
	try {
		return withInheritedLessons(prompt, await lessonsForChildBrief(prompt));
	} catch {
		return prompt;
	}
}

export default function humminSubagents(pi: ExtensionAPI): void {
	const manager = new ProcessManager(join(getAgentDir(), "subagents"), "task");
	/** Offline model the user named -> the user message whose task was refused for swapping it. */
	const heldSwaps = new Map<string, string>();

	/** Find a task across ALL managers, including ones adopted from a previous session. */
	const adoptedTask = (id: string): ProcessJob | undefined => {
		const job = findProcessJob(id);
		return job?.kind === "task" ? job : undefined;
	};

	const deliverCompletion = async (finished: ProcessJob, meta: TaskMeta): Promise<void> => {
		const duration = Date.now() - finished.startedAt;
		const excerpt = childReportExcerpt(jobOutput(finished), finished.logFile);
		const suffix = await acceptanceSuffix(finished, meta.what, meta.cwd, excerpt);
		void pi.sendMessage(
			{
				customType: "hummin-task",
				content: taskResultText(finished, excerpt) + suffix,
				display: true,
				details: {
					label: `"${meta.what}"`,
					model: meta.model,
					state: finished.state,
					exitCode: finished.exitCode,
					durationMs: duration,
				},
			},
			{ deliverAs: "followUp", triggerTurn: true },
		);
	};
	// Collapsible completion rows for background task reports. Collapsed by
	// default: glyph, label, exit, duration. Expanded shows the full report.
	// extension load. Optional call: headless fakes in tests omit it.
	pi.registerMessageRenderer?.("hummin-task", (message, options, theme) => {
		const text = messageText(message);
		const info = parseTaskCompletion(text, message.details);
		const color = info.state === "completed" ? "success" : info.state === "running" ? "accent" : "error";
		const label = theme.fg("toolTitle", theme.bold("Task completed"));
		const glyph = theme.fg(color, stateGlyph(info.state as ProcessJob["state"]));
		const detail = info.model ? `${info.label} · ${info.model}` : info.label;
		const suffix = `  ${theme.fg("muted", `· exit ${info.exitCode ?? "none"}${info.durationMs === null ? "" : ` · ${formatDuration(info.durationMs)}`}`)}`;
		const component = new NoticeComponent(
			(width: number) => buildCollapsedRow(width, `${glyph} ${label}`, detail, suffix),
			text,
		);
		component.expanded = options.expanded;
		return component;
	});
	// Collapsible one-line rows for monitor notifications (delivered by the
	// monitor extension, which sends no details object - the renderer parses
	// the known text shape). Collapsed: `Monitor · <id> · N lines` or the
	// lifecycle state; expanded shows the captured output.
	pi.registerMessageRenderer?.("hummin-monitor", (message, options, theme) => {
		const text = messageText(message);
		const info = parseMonitorNotice(text);
		const label = theme.fg("toolTitle", theme.bold("Monitor"));
		const detail = info.kind === "output" ? `${info.detail} · ${info.lines ?? 0} lines` : info.detail;
		const suffix = info.state ? `  ${theme.fg("muted", `· ${info.state}`)}` : "";
		const component = new NoticeComponent((width: number) => buildCollapsedRow(width, label, detail, suffix), text);
		component.expanded = options.expanded;
		return component;
	});
	pi.on("session_start", async () => {
		// Re-point completion delivery of tasks adopted from an outgoing session
		// (user chose "continue running" on clear) at THIS session.
		for (const job of adoptRunningJobs("task")) {
			const meta = taskMeta.get(job.id);
			if (meta) {
				job.onComplete = (finished: ProcessJob) => {
					taskMeta.delete(finished.id);
					void deliverCompletion(finished, meta);
				};
			}
		}
	});

	pi.on("before_agent_start", (_event, ctx) => {
		if (!pi.getActiveTools().includes("task")) return;
		const sent = ctx.sessionManager
			.getEntries()
			.some((entry) => entry.type === "custom_message" && entry.customType === TASK_MODELS_MESSAGE);
		if (sent) return;
		return { message: { customType: TASK_MODELS_MESSAGE, content: taskModelsNote(ctx), display: false } };
	});

	pi.on("session_shutdown", async (event?) => {
		// Keep tasks alive across a session switch the user chose to migrate;
		// the incoming session's instance re-adopts them on session_start.
		const migrating = event?.reason !== "quit" && migrationChoice() === "migrate";
		if (!migrating) {
			taskMeta.clear();
			await manager.close();
		}
	});
	pi.registerCommand?.("background", {
		description: "List running background tasks and monitors",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui?.notify?.(describeAllProcesses(), "info");
				return;
			}
			let action: string | undefined = undefined;
			while (action !== "Close") {
				const selected = await ctx.ui?.custom<BackgroundJobRow | undefined>(
					(tui, theme, kb, done) => new BackgroundPanelComponent(tui, theme, kb, done),
				);
				if (!selected) return;
				action = await ctx.ui?.select(`Background ${selected.kind}: ${selected.label}`, [
					"View tail",
					"Cancel",
					"Close",
				]);
				if (!action) return;
				const job = findProcessJob(selected.id);
				if (action === "View tail") {
					ctx.ui?.notify?.(job ? tailText(job) : "Job no longer exists", "info");
				} else if (action === "Cancel") {
					if (!job || job.state !== "running") {
						ctx.ui?.notify?.("Job is not running", "warning");
						continue;
					}
					if (!(await ctx.ui?.confirm?.("Cancel background job", `${selected.kind}: ${selected.label}`))) continue;
					job.stop();
					await job.done;
					refreshBackgroundStatus(ctx.ui);
					ctx.ui?.notify?.(`Cancelled ${selected.kind}: ${selected.label}`, "info");
				}
			}
		},
	});
	pi.registerTool({
		name: "task",
		label: "Task (subagent)",
		description:
			"Run a bounded independent hummin session. Supply a complete brief: children cannot see this conversation. Unless inherit is \"none\", a bounded set of relevant lessons from the parent session's memory store is prepended to the brief, and children run with read-only access to the memory vault: they can search it with the vault tool but cannot fold, distill, or write to it. persona runs the child under a named brief resolved from .hummin/agents/<name>.md or ~/.hummin/agent/agents/<name>.md. after_task_id chains this child onto a prior task: it waits for that task to finish and replaces {previous} in the prompt with its final report. Issue several task calls in one turn to run children concurrently. On completion the result carries the child's final report (bounded tail of its output; the full log path is included). Background completion is delivered automatically as a follow-up message with the same report. Children share the selected working directory; give concurrent writers separate directories.",
		promptSnippet:
			"task: delegate a bounded task to an independent session; model is fast, local or an exact provider/model from task_models",
		parameters: Type.Object({
			prompt: Type.String({ minLength: 1 }),
			cwd: Type.Optional(Type.String()),
			inherit: Type.Optional(
				Type.Union([Type.Literal("lessons"), Type.Literal("none")], {
					description:
						"\"lessons\" (default) prepends relevant lessons from the parent session's memory store to the brief; \"none\" sends the brief as-is.",
					default: "lessons",
				}),
			),
			persona: Type.Optional(
				Type.String({
					description:
						"Named persona prepended to the brief, resolved from .hummin/agents/<name>.md (project, trust-gated) or ~/.hummin/agent/agents/<name>.md (global).",
				}),
			),
			after_task_id: Type.Optional(
				Type.String({
					description:
						"Wait for this prior task to finish before starting. Use {previous} in the prompt to interpolate the prior task's final report into this brief.",
				}),
			),
			model: Type.Optional(
				Type.String({
					description:
						"fast (cloud), local (first online fleet model), or an exact provider/model from the session's model list or task_models. Default: your own model when you run on the fleet, else fast.",
				}),
			),
			tools: Type.Optional(
				Type.String({
					description:
						"Comma-separated tools for the child; it then also starts without skills, context files and MCP. \"all\" gives the full set. Default: the full set, or read,bash,edit,write,grep for small fleet models.",
				}),
			),
			thinking: Type.Optional(Type.String({ description: "Thinking level for the child (off, minimal, low, medium, high, xhigh, max). Leave out for the model's lowest level; small models often support only off." })),
			reviewId: Type.Optional(Type.String({ description: "Exact System-1 dispatch review ID to accept." })),
			overrideReason: Type.Optional(Type.String({ description: "Reasoned override for the exact System-1 dispatch review." })),
			timeout_sec: Type.Optional(Type.Number({ minimum: 1, maximum: 86400 })),
			background: Type.Optional(Type.Boolean()),
		}),
		// Collapsed call row mirrors the shell renderers: padded label, prompt
		// label + model trimmed to the viewport, and a state suffix.
		renderCall(args, toolTheme, context) {
			const model = args?.model?.trim() || "default model";
			const label = toolTheme.fg("toolTitle", toolTheme.bold("Task"));
			const detail = taskCallDetail(args?.prompt ?? "", model);
			// No "running" suffix here: renderCall components are not rebuilt when
			// the call settles, so a cached suffix would claim "running" forever.
			// Live state lives in /background, the footer segment, and the
			// collapsible completion message.
			const suffix = "";
			const expandedText = new Text(`${label}  ${args?.prompt ?? ""}`, 0, 0);
			const expanded = context.expanded;
			return {
				render(width: number): readonly string[] {
					if (expanded) return expandedText.render(width);
					return [buildCollapsedRow(width, label, detail, suffix)];
				},
				invalidate(): void {
					expandedText.invalidate();
				},
			};
		},
		async execute(_id, params, signal, _update, ctx) {
			const cwd = resolve(ctx.cwd, params.cwd ?? ".");
			let cwdStat;
			try {
				cwdStat = statSync(cwd);
			} catch {
				throw new Error(`Not a directory: ${cwd}`);
			}
			if (!cwdStat.isDirectory()) throw new Error(`Not a directory: ${cwd}`);
			let childPrompt = await resolveChildPrompt(params.prompt, params.inherit);
			if (params.persona?.trim()) {
				const personaName = params.persona.trim();
				childPrompt = composePersonaPrompt(
					personaName,
					resolvePersonaBody(personaName, { projectTrusted: ctx.isProjectTrusted(), cwd: ctx.cwd, agentDir: getAgentDir() }),
					childPrompt,
				);
			}
			if (params.after_task_id?.trim()) {
				const priorId = params.after_task_id.trim();
				const prior = manager.jobs.get(priorId) ?? adoptedTask(priorId);
				if (!prior) throw new Error(`Unknown task: ${priorId}`);
				if (prior.state === "running") {
					// Chaining waits for the referenced task; aborting the turn
					// aborts the wait without cancelling the prior task.
					const aborted = new Promise<never>((_, reject) => {
						signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
					});
					await Promise.race([prior.done, aborted]);
				}
				if (childPrompt.includes(PREVIOUS_PLACEHOLDER)) {
					childPrompt = interpolatePrevious(childPrompt, childReportExcerpt(jobOutput(prior), prior.logFile));
				}
			}
			const review = await prepareChildDispatch({
				kind: "task",
				prompt: childPrompt,
				cwd,
				model: params.model?.trim() || defaultTaskModel(ctx.model),
				thinking: params.thinking?.trim() as ThinkingLevel | undefined,
				reviewId: params.reviewId,
				overrideReason: params.overrideReason,
			}, { modelRegistry: ctx.modelRegistry }, { agentDir: getAgentDir() });
			if (review.action === "block") throw new Error(review.reason ?? `Dispatch held for review ${review.reviewId ?? "unknown"}`);
			if (review.action === "advisory") ctx.ui?.notify?.(review.reason ?? "System-1 dispatch advisory", "warning");
			const model = resolveTaskModel(`${review.configuration.provider}/${review.configuration.modelId}`, ctx);
			const userText = extractUserTexts(ctx.sessionManager.getBranch()).at(-1) ?? "";
			const swapped = swappedOfflineModel(userText, model, ctx);
			// The hold ends with the user's next message, so a word that only looks like a model name costs one question.
			if (swapped && (heldSwaps.get(swapped) ?? userText) === userText) {
				heldSwaps.set(swapped, userText);
				throw new Error(
					`The user named ${swapped}, which is offline, and this task would run on ${model.provider}/${model.id} instead. Do not retry with another model. Tell the user it is offline and ask whether to start it or use another model.`,
				);
			}
			const thinking = review.configuration.thinking;
			const summary = params.prompt.replace(/\s+/g, " ").trim();
			const what = summary.length > 72 ? `${summary.slice(0, 72)}…` : summary || "(empty prompt)";
			const argv = humminArgv([
				"-p",
				childPrompt,
				"--provider",
				model.provider,
				"--model",
				model.id,
				"--thinking",
				thinking,
				...childPromptFlags(model, params.tools),
			]);
			const job = manager.start({
				command: argv.command,
				args: argv.args,
				cwd,
				kind: "task",
				label: `"${what}" · ${model.provider}/${model.id}`,
				timeoutMs: (params.timeout_sec ?? 600) * 1000,
				// HUMMIN_MEMORY=0 (forced by ProcessManager) stops the child's own
				// shutdown distillation (the recursion bug class); HUMMIN_MEMORY_TOOLS=1
				// loads the memory extension tools-only, so the child can search the
				// read-only vault without fold/distill/recall-injection writes.
				env: { HUMMIN_MEMORY_TOOLS: "1" },
				// Background tasks outlive the turn: they must NOT inherit the
				// tool-call AbortSignal, or interrupting the agent (escape) would
				// cancel every job spawned during the run. Only foreground tasks
				// are abortable via the turn signal.
				signal: params.background ? undefined : signal,
				onComplete: params.background
					? (finished) => {
							// Delivery dedupe: the followUp message renders the summary, so a
							// notify() of the same describeJob() text here would deliver it twice.
							// ProcessManager.finish is once-guarded (settled flag), so this
							// callback fires at most once per job; deliverCompletion's awaited
							// acceptance read (bounded by ACCEPT_READ_TIMEOUT_MS) happens after
							// that guarantee. A session switch landing inside that await window
							// would target the outgoing session's pi and drop the follow-up
							// delivery; the report stays on disk at the job's log path. Accepted
							// deliberately: the window is bounded and rare.
							const meta = taskMeta.get(finished.id);
							taskMeta.delete(finished.id);
							if (!meta) return;
							void deliverCompletion(finished, meta);
						}
					: undefined,
			});
			// Adoption metadata: lets a session that migrates this task rebuild the
			// completion message. Deleted by the completion hook on delivery. Metas
			// written by a pre-cwd build carry no cwd after adoption; the read then
			// falls back to the process cwd through resolveDecisionEngine's default
			// (upgrade window only, graceful).
			if (params.background) {
				taskMeta.set(job.id, { what, model: `${model.provider}/${model.id}`, cwd });
			}
			refreshBackgroundStatus(ctx.ui);
			// Make the spawn visible to the user immediately, with what it is and where it logs
			ctx.ui?.notify?.(`Started background ${describeJob(job)}`, "info");
			if (!params.background) await job.done;
			refreshBackgroundStatus(ctx.ui);
			// One log read serves the result text and the acceptance read.
			const excerpt = childReportExcerpt(jobOutput(job), job.logFile);
			const resultText = taskResultText(job, excerpt) + (await acceptanceSuffix(job, what, cwd, excerpt));
			return {
				content: [{ type: "text", text: resultText }],
				details: { taskId: job.id },
				isError: job.state !== "running" && job.state !== "completed",
			};
		},
	});
	pi.registerTool({
		name: "task_models",
		label: "Task models",
		description: "List the model values the task tool accepts right now, and the fleet models that are offline.",
		promptSnippet: "task_models: list the exact provider/model values for task",
		parameters: Type.Object({}),
		async execute(_id, _params, _signal, _update, ctx) {
			return { content: [{ type: "text", text: describeChildModels(ctx) }], details: {} };
		},
	});
	for (const action of ["status", "cancel"] as const) {
		pi.registerTool({
			name: `task_${action}`,
			label: `Task ${action}`,
			description:
				action === "status"
					? "Read a child task's state and output tail."
					: "Cancel a child task owned by this session.",
			parameters: Type.Object({ task_id: Type.String() }),
			async execute(_id, params, _signal, _update, ctx) {
				const job = manager.jobs.get(params.task_id) ?? adoptedTask(params.task_id);
				if (!job) throw new Error(`Unknown task: ${params.task_id}`);
				if (action === "cancel") {
					job.stop();
					await job.done;
				}
				refreshBackgroundStatus(ctx.ui);
				return { content: [{ type: "text", text: taskResultText(job) }], details: { taskId: job.id } };
			},
		});
	}
}
