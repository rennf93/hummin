import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getAgentDir, SettingsManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { buildCatalog, decideRightSize, type ModelLike, type ModelProfile, type RightSizeConfig, type ThinkingLevel } from "./model-rightsize.ts";
import { resolveDecisionEngine, sys1Fetch } from "./decision-engine.ts";
export type { ThinkingLevel } from "./model-rightsize.ts";

export type ChildDispatchKind = "task" | "cron" | "memory-distill" | "memory-fold";
export interface DispatchReceipt { reviewId: string; fingerprint: string; kind: ChildDispatchKind; prompt: string; cwd: string; configuration: { provider: string; modelId: string; thinking: ThinkingLevel }; recommendation?: { provider: string; modelId: string; thinking: ThinkingLevel }; }
export interface ChildDispatchInput { kind: ChildDispatchKind; prompt: string; cwd: string; model?: string; thinking?: ThinkingLevel; reviewId?: string; overrideReason?: string; receipt?: DispatchReceipt; }
export interface ChildDispatchOptions { agentDir?: string; sys1?: (state: string, questions: { name: string; type: "choice" | "score"; instructions: string; criteria: string[] }[]) => Promise<{ answer: string; p: number }[]>; sys1TimeoutMs?: number; profiles?: readonly ModelProfile[]; config?: RightSizeConfig; }
type Ctx = { modelRegistry: { getAvailable(): readonly Model<Api>[] } };
interface Held { receipt: DispatchReceipt; reason: string; status: "pending" | "accepted" | "overridden"; confidence?: number; margin?: number; }
const pathFor = (dir: string) => join(dir, "child-dispatch-reviews.json");
// A corrupt store must never brick every dispatch (prepareChildDispatch reads
// on every task/cron/memory path): an unreadable or malformed file is
// quarantined (best effort) and treated as empty. The append-only
// child-dispatch-reviews.log audit trail is unaffected.
const quarantineCorruptStore = (dir: string): void => { try { renameSync(pathFor(dir), `${pathFor(dir)}.corrupt-${process.pid}-${Date.now()}`); } catch { /* leave the file in place */ } };
const read = (dir: string): Held[] => {
 let text: string;
 try { text = readFileSync(pathFor(dir), "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; return []; }
 try { const value = JSON.parse(text) as unknown; if (!Array.isArray(value)) throw new Error("Invalid child dispatch review store."); return value as Held[]; } catch { quarantineCorruptStore(dir); return []; }
};
// Every allowed dispatch appends an accepted record; keep the store bounded.
// Pruning a long-idle receipt is fail-safe: its next retry is re-reviewed.
const MAX_STORE_RECORDS = 200;
const write = (dir: string, value: Held[]) => { const capped = value.length > MAX_STORE_RECORDS ? value.slice(-MAX_STORE_RECORDS) : value; mkdirSync(dir, { recursive: true }); const path = pathFor(dir); const tmp = path + "." + process.pid + "." + randomUUID(); writeFileSync(tmp, JSON.stringify(capped, null, 2), { mode: 0o600 }); renameSync(tmp, path); };
// Concurrent prepareChildDispatch calls each read the store snapshot and the
// second write would clobber the first receipt (observed: "keeps concurrent
// independent pending reviews" intermittently dropping a review). This
// tail-chained mutex serializes the read -> review -> write critical section.
// `write` stays synchronous: re-entering the lock from inside the critical
// section would deadlock, and sync writes from resolveChildDispatchReview are
// atomic under JS single-threading.
const storeLocks = new Map<string, Promise<unknown>>();
const withStoreLock = async <T>(dir: string, fn: () => Promise<T>): Promise<T> => {
	const prior = storeLocks.get(dir) ?? Promise.resolve();
	const run = prior.catch(() => undefined).then(fn);
	storeLocks.set(dir, run);
	try { return await run; } finally { if (storeLocks.get(dir) === run) storeLocks.delete(dir); }
};
const audit = (dir: string, record: Record<string, unknown>) => { try { appendFileSync(join(dir, "child-dispatch-reviews.log"), JSON.stringify({ ...record, ts: new Date().toISOString() }) + "\n"); } catch { return; } };
const fingerprint = (input: ChildDispatchInput, configuration: { provider: string; modelId: string; thinking: ThinkingLevel }) => createHash("sha256").update(JSON.stringify([input.kind, input.prompt, input.cwd, configuration])).digest("hex").slice(0, 24);
/** One System-1 choice/score read from the active decision engine, for the
 * child-dispatch right-size review. Throws on any failure so callers can
 * degrade to advisory. */
export async function createSys1ChoiceCall(state: string, questions: { name: string; type: "choice" | "score"; instructions: string; criteria: string[] }[], timeoutMs?: number): Promise<{ answer: string; p: number; probabilities?: Record<string, number> }[]> {
	const engine = resolveDecisionEngine();
	const effectiveTimeout = timeoutMs ?? engine.dispatchTimeoutMs;
	const response = await sys1Fetch(engine, JSON.stringify({ state, questions: Object.fromEntries(questions.map((question) => [question.name, { type: question.type, instructions: question.instructions, criteria: question.criteria }])) }), effectiveTimeout);
	if (!response.ok) throw new Error("System-1 HTTP " + response.status);
	const payload = await response.json() as { answers?: Record<string, { choice?: string; score?: number; probabilities?: Record<string, number>; answer_confidence?: number }> };
	return questions.map((question) => {
		const answer = payload.answers?.[question.name];
		const selected = question.type === "choice" ? answer?.choice : typeof answer?.score === "number" ? question.criteria[Math.round(answer.score)] : undefined;
		const probability = selected ? answer?.probabilities?.[selected] : undefined;
		if (!selected || !Number.isFinite(probability)) throw new Error("System-1 returned an invalid choice");
		return { answer: selected, p: probability as number, probabilities: answer?.probabilities };
	});
}
export function resolveChildModel(requested: string | undefined, ctx: Ctx): Model<Api> | undefined {
 const value = requested?.trim() || "fast"; const models = ctx.modelRegistry.getAvailable().filter(canWriteText);
 if (value === "fast") return models.find((model) => model.provider === "zai" && model.id === "glm-5.3-flash");
 if (value === "local") return models.find((model) => "humminHost" in model && !(("humminOffline" in model) && model.humminOffline));
 // Exact provider/model lookups must not resolve an offline fleet entry: the
 // committed subagent model-routing contract rejects offline models (the
 // rewrite silently accepted them, breaking test/hummin-processes.test.ts).
 const online = models.filter((model) => !isOffline(model));
 const loose = looseModelName(value);
 return online.find((model) => modelName(model) === value) ?? online.find((model) => looseModelName(modelName(model)) === loose);
}
const modelName = (model: Model<Api>): string => model.provider + "/" + model.id;
// shortcut: matched by name; use the server's output_modalities ("decisions") once hummin-local keeps it.
const canWriteText = (model: Model<Api>): boolean => !("humminHost" in model && /^clef\b/i.test(model.id));
const isOffline = (model: Model<Api>): boolean => "humminOffline" in model && Boolean(model.humminOffline);
// Fleet provider ids keep the spaces of the configured host label ("llamacpp-rennberry hq-9994"), and models write hyphens there.
const looseModelName = (name: string): string => name.trim().replace(/^"|"$/g, "").toLowerCase().replace(/[\s_-]+/g, "-").replace(":", "/");
const MAX_LISTED_MODELS = 40;
const listedModel = (model: Model<Api>): string => JSON.stringify(modelName(model)) + (model.name ? " = " + model.name : "");
/** The online fleet models, one per line: the quoted value to pass, then the readable name with its host. */
export function onlineFleetModels(ctx: Ctx): string[] {
 return ctx.modelRegistry.getAvailable().filter((model) => "humminHost" in model && !isOffline(model) && canWriteText(model)).map(listedModel);
}
/** The fleet models that are off, one per line with the hosts that have them. */
export function offlineFleetModels(ctx: Ctx): string[] {
 const hosts = new Map<string, string[]>();
 for (const model of ctx.modelRegistry.getAvailable()) if (isOffline(model) && canWriteText(model)) hosts.set(model.id, [...(hosts.get(model.id) ?? []), String((model as { humminHost?: string }).humminHost ?? model.provider)]);
 return [...hosts].map(([id, names]) => `${id} (${names.join(", ")})`);
}
/** The model values a task accepts right now, then the fleet models that are off. */
export function describeChildModels(ctx: Ctx): string {
 const models = ctx.modelRegistry.getAvailable(); const fleet = onlineFleetModels(ctx);
 const cloud = models.filter((model) => !("humminHost" in model)).map(listedModel); const offline = offlineFleetModels(ctx);
 const more = cloud.length > MAX_LISTED_MODELS ? `\n... and ${cloud.length - MAX_LISTED_MODELS} more` : "";
 return [
  `Fleet, online:\n${fleet.join("\n") || "none"}`,
  `Cloud:\n"fast"${cloud.length ? "\n" + cloud.slice(0, MAX_LISTED_MODELS).join("\n") + more : ""}`,
  ...(offline.length ? [`Fleet, offline (only the user can start these):\n${offline.join("\n")}`] : []),
 ].join("\n\n");
}
export function unknownChildModelReason(requested: string | undefined, ctx: Ctx): string {
 const value = requested?.trim() || "fast"; const loose = looseModelName(value);
 if (ctx.modelRegistry.getAvailable().some((model) => isOffline(model) && looseModelName(modelName(model)) === loose)) return `Child model "${value}" is offline. Ask the user to start it, or pass one of the quoted values as model:\n${describeChildModels(ctx)}`;
 return `Unknown child model "${value}". Pass one of the quoted values as model, spaces included:\n${describeChildModels(ctx)}`;
}
/** The part of a model ID people type: "FrostWolfAI_Frost-Cyber-Mini-v1.1-Q4_0.gguf" gives "frost-cyber-mini". */
function spokenName(model: Model<Api>): string {
 const file = (model.id.split("/").at(-1) ?? "").replace(/^[^_.]+_(?=[a-z]{2})/i, "").toLowerCase();
 const [first, ...rest] = file.split(/[-_\s]+/);
 const version = rest.findIndex((word) => /^(v|x|i|q|iq|bf|fp)?\d/.test(word));
 return [first, ...(version < 0 ? rest : rest.slice(0, version))].join("-");
}
/** The offline fleet model the user named, when `chosen` is one they did not name. Undefined when nothing was swapped. */
export function swappedOfflineModel(userText: string, chosen: Model<Api>, ctx: Ctx): string | undefined {
 const fleet = ctx.modelRegistry.getAvailable().filter((model) => ("humminHost" in model || isOffline(model)) && canWriteText(model));
 const text = `-${userText.toLowerCase().replace(/[^a-z0-9.]+/g, "-")}-`.replace(/\.(?=-)/g, "");
 const says = (name: string): boolean => name.length > 2 && text.includes(`-${name}-`);
 const firstWord = (name: string): string => name.split("-")[0];
 const chosenName = spokenName(chosen);
 if (says(chosenName) || says(firstWord(chosenName))) return undefined;
 const known = new Set([...fleet.map(spokenName), chosenName]);
 // shortcut: matches a whole name or its first word ("Tulu" misses DR-Tulu2, "Qwen" misses Qwen3.8); add aliases to the fleet settings if that matters.
 // "cyber" starts several names, so on its own it names none of them.
 const named = (name: string): boolean => says(name) || (says(firstWord(name)) && [...known].filter((other) => firstWord(other) === firstWord(name)).length === 1);
 const online = new Set(fleet.filter((model) => !isOffline(model)).map(spokenName));
 return [...known].filter((name) => name !== chosenName && !online.has(name) && named(name)).sort((a, b) => b.length - a.length)[0];
}
export async function prepareChildDispatch(input: ChildDispatchInput, ctx: Ctx, options: ChildDispatchOptions = {}): Promise<{ action: "allow" | "block" | "advisory"; reviewId?: string; reason?: string; configuration: { provider: string; modelId: string; thinking: ThinkingLevel }; receipt?: DispatchReceipt }> {
 if (!options.agentDir) options.agentDir = getAgentDir();
 if (!options.sys1) options.sys1 = (state, questions) => createSys1ChoiceCall(state, questions, options.sys1TimeoutMs);
 if (!options.config || !options.profiles) {
  try {
   const settings = SettingsManager.create(input.cwd);
   const raw = settings.getGlobalSettings() as SettingsManagerSettings;
   const project = settings.getProjectSettings() as SettingsManagerSettings;
   const source = { ...raw, ...project };
   options.config ||= settings.getRightSizeConfig();
   const rightSizeSource = source.rightSize as { profiles?: unknown } | undefined;
   options.profiles ||= Array.isArray(rightSizeSource?.profiles) ? rightSizeSource.profiles as ModelProfile[] : [];
  } catch {
   options.config ||= { enabled: true, swingThreshold: 0.6 };
   options.profiles ||= [];
  }
 }
 const model = resolveChildModel(input.model, ctx); if (!model) return { action: "block", reason: unknownChildModelReason(input.model, ctx), configuration: { provider: "", modelId: input.model || "", thinking: input.thinking || "off" } };
 const levels = ("thinkingLevels" in model && model.thinkingLevels ? model.thinkingLevels : getSupportedThinkingLevels(model as Model<Api>)) as ThinkingLevel[]; const thinking = input.thinking || (levels.includes("off") ? "off" : levels[0]); if (!levels.includes(thinking)) return { action: "block", reason: `${modelName(model as Model<Api>)} does not support thinking "${thinking}". Supported: ${levels.join(", ")}.`, configuration: { provider: model.provider, modelId: model.id, thinking } };
 const configuration = { provider: model.provider, modelId: model.id, thinking }; const base: ChildDispatchInput = { kind: input.kind, prompt: input.prompt, cwd: input.cwd, model: model.provider + "/" + model.id, thinking }; const id = fingerprint(base, configuration);
 // All receipt resolution and store writes happen inside the lock: the
 // pre-lock fast path this once duplicated could write an override outside
 // the mutex, reintroducing the exact clobber race the lock exists for.
 return withStoreLock(options.agentDir ?? "", async () => {
  const records = options.agentDir ? read(options.agentDir) : [];
  const prior = input.reviewId ? records.find((entry) => entry.receipt.reviewId === input.reviewId) : records.find((entry) => entry.receipt.fingerprint === id);
  if ((input.reviewId || input.receipt) && !prior) return { action: "block" as const, reviewId: input.reviewId, reason: "Unknown child dispatch review.", configuration };
  if (prior) {
   if (input.receipt && (input.receipt.reviewId !== prior.receipt.reviewId || input.receipt.fingerprint !== prior.receipt.fingerprint)) return { action: "block" as const, reviewId: prior.receipt.reviewId, reason: "Forged dispatch receipt.", configuration };
   const recommendationMatch = prior.receipt.recommendation && prior.receipt.recommendation.provider === configuration.provider && prior.receipt.recommendation.modelId === configuration.modelId && prior.receipt.recommendation.thinking === configuration.thinking;
   if ((!recommendationMatch && prior.receipt.fingerprint !== id) || prior.receipt.prompt !== input.prompt || prior.receipt.cwd !== input.cwd || prior.receipt.kind !== input.kind) return { action: "block" as const, reviewId: prior.receipt.reviewId, reason: "Dispatch receipt does not match this request.", configuration };
   if (input.overrideReason && input.overrideReason.trim().length < 12) return { action: "block" as const, reviewId: prior.receipt.reviewId, reason: "A reasoned override is required.", configuration };
   if (prior.status === "accepted" || prior.status === "overridden") return { action: "allow" as const, reviewId: prior.receipt.reviewId, reason: prior.reason, configuration: prior.status === "accepted" && prior.receipt.recommendation ? prior.receipt.recommendation : prior.receipt.configuration, receipt: prior.receipt };
   if (prior.status === "pending" && !input.overrideReason) return { action: "block" as const, reviewId: prior.receipt.reviewId, reason: prior.reason, configuration };
   if (input.overrideReason) { prior.status = "overridden"; prior.reason = input.overrideReason.trim(); if (options.agentDir) write(options.agentDir, records); return { action: "allow" as const, reviewId: prior.receipt.reviewId, reason: prior.reason, configuration, receipt: prior.receipt }; }
  }
  const receipt: DispatchReceipt = { reviewId: randomUUID(), fingerprint: id, kind: input.kind, prompt: input.prompt, cwd: input.cwd, configuration };
  const candidates = ctx.modelRegistry.getAvailable().map((entry) => ({ provider: entry.provider, id: entry.id, reasoning: entry.reasoning, cost: entry.cost, local: ("humminHost" in entry) || ("humminOffline" in entry), thinkingLevels: ("thinkingLevels" in entry && entry.thinkingLevels ? entry.thinkingLevels : getSupportedThinkingLevels(entry as Model<Api>)) as ThinkingLevel[] }));
  let decision; try { decision = await decideRightSize({ subtask: input.prompt, requested: model.provider + "/" + model.id, thinking, catalog: buildCatalog(candidates as ModelLike[], options.profiles), config: options.config || { enabled: true, swingThreshold: 0.6 }, sys1: options.sys1 || (async () => { throw new Error("System-1 unavailable"); }) }); } catch { return { action: "advisory" as const, reason: "System-1 engine unavailable; dispatch allowed.", configuration }; }
  // Re-read after the sys1 await: a sync writer (resolveChildDispatchReview)
  // may have updated the store while this review was in flight; its update
  // must not be clobbered by the stale pre-await snapshot.
  const latest = options.agentDir ? read(options.agentDir) : records;
  if (decision.action !== "block") {
   receipt.recommendation = configuration;
   if (options.agentDir) {
	  write(options.agentDir, latest.concat({ receipt, reason: decision.reason || "Dispatch approved.", status: "accepted", confidence: decision.consulted ? decision.confidence : undefined, margin: decision.margin }));
	  if (decision.consulted) audit(options.agentDir, { reviewId: receipt.reviewId, action: decision.action, confidence: decision.confidence, margin: decision.margin });
   }
   return { action: decision.action, reviewId: receipt.reviewId, reason: decision.reason, configuration, receipt };
  }
  receipt.recommendation = decision.suggestedModel;
  const reason = (decision.reason || "The sys1 gate held dispatch.") + " Review ID: " + receipt.reviewId;
  if (options.agentDir) { write(options.agentDir, latest.concat({ receipt, reason, status: "pending" })); audit(options.agentDir, { reviewId: receipt.reviewId, action: "hold", kind: input.kind }); }
  return { action: "block" as const, reviewId: receipt.reviewId, reason, configuration };
 });
}
interface SettingsManagerSettings { rightSize?: { profiles?: unknown }; }
export function listChildDispatchReviews(agentDir = getAgentDir()): Held[] { return read(agentDir); }
export function resolveChildDispatchReview(reviewId: string, reason: string, agentDir = getAgentDir(), mode: "accept" | "override" = "override"): Held {
 const records = read(agentDir); const record = records.find((entry) => entry.receipt.reviewId === reviewId);
 if (!record) throw new Error("Unknown child dispatch review: " + reviewId);
 if (reason.trim().length < 12) throw new Error("A reasoned override is required.");
 if (mode === "accept" && !record.receipt.recommendation) throw new Error("This review has no recommendation to accept.");
 record.status = mode === "accept" ? "accepted" : "overridden"; record.reason = reason.trim(); write(agentDir, records); audit(agentDir, { reviewId, action: mode }); return record;
}
export function registerChildDispatchReviewTool(pi: ExtensionAPI): void { pi.registerTool({ name: "child_dispatch_review", label: "Child dispatch review", description: "List or resolve held child dispatch reviews.", parameters: Type.Object({ action: Type.Union([Type.Literal("list"), Type.Literal("accept"), Type.Literal("override")]), review_id: Type.Optional(Type.String()), reason: Type.Optional(Type.String()) }), async execute(_id, params) { const input = params as { action: "list" | "accept" | "override"; review_id?: string; reason?: string }; if (input.action === "list") return { content: [{ type: "text", text: JSON.stringify(listChildDispatchReviews(), null, 2) }], details: {} }; if (!input.review_id || !input.reason) throw new Error("review_id and reason are required"); const record = resolveChildDispatchReview(input.review_id, input.reason, getAgentDir(), input.action); return { content: [{ type: "text", text: "Resolved " + record.receipt.reviewId }], details: {} }; } }); }
