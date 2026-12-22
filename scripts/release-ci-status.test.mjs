import assert from "node:assert/strict";
import test from "node:test";
import { macosJobsWithoutMachine } from "./release-ci-status.mjs";

const step = { name: "Test" };
const linux = { name: "test (ai, ubuntu-latest)", status: "completed", conclusion: "success", steps: [step] };
const macos = { name: "test (ai, macos-15)", status: "completed", conclusion: "cancelled", steps: [] };

for (const [label, jobs, expected] of [
	["a cancelled macOS job without steps", [linux, macos], [macos.name]],
	["a macOS job still in the queue", [linux, { ...macos, status: "queued", conclusion: "" }], [macos.name]],
	["a macOS job next to one that passed", [linux, macos, { ...macos, conclusion: "success", steps: [step] }], [macos.name]],
	["a macOS job that failed", [linux, { ...macos, conclusion: "failure", steps: [step] }], []],
	["a macOS job cancelled while it ran", [linux, { ...macos, steps: [step] }], []],
	["a macOS job that is running", [linux, { ...macos, status: "in_progress", conclusion: "" }], []],
	["a failed Linux job", [{ ...linux, conclusion: "failure" }, macos], []],
	["a Linux job still in the queue", [{ ...linux, status: "queued", conclusion: "", steps: [] }, macos], []],
	["no jobs", [], []],
]) {
	test(`macosJobsWithoutMachine: ${label}`, () => assert.deepEqual(macosJobsWithoutMachine(jobs), expected));
}
