import { type Box, Container, Text, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test } from "vitest";
import type { MarkdownTransformContext, MarkdownTransformer } from "../src/core/extensions/types.ts";
import { BranchSummaryMessageComponent } from "../src/modes/interactive/components/branch-summary-message.ts";
import { CompactionSummaryMessageComponent } from "../src/modes/interactive/components/compaction-summary-message.ts";
import { SkillInvocationMessageComponent } from "../src/modes/interactive/components/skill-invocation-message.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const WIDTH = 80;
const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";

function renderText(component: Box): string {
	return stripAnsi(component.render(WIDTH).join("\n"));
}

function clickRow(component: Box, marker: string): void {
	const lines = component.render(WIDTH);
	const row = lines.findIndex((line) => stripAnsi(line).includes(marker));
	expect(row).toBeGreaterThanOrEqual(0);
	const event: TuiMouseEvent = {
		type: "click",
		button: "left",
		x: 2,
		y: row,
		screenX: 2,
		screenY: row,
		width: WIDTH,
		height: lines.length,
		shift: false,
		alt: false,
		ctrl: false,
		clickCount: 1,
	};
	expect(component.handleMouse(event)?.handled).toBe(true);
}

describe("collapsible message components", () => {
	beforeAll(() => initTheme("dark"));

	test("toggles a compaction summary when clicked", () => {
		const component = new CompactionSummaryMessageComponent({
			role: "compactionSummary",
			summary: "compaction details",
			tokensBefore: 1234,
			timestamp: Date.now(),
		});

		expect(renderText(component)).not.toContain("compaction details");
		clickRow(component, "[compaction]");
		expect(renderText(component)).toContain("compaction details");
		clickRow(component, "[compaction]");
		expect(renderText(component)).not.toContain("compaction details");
	});

	test("toggles a branch summary when clicked", () => {
		const component = new BranchSummaryMessageComponent({
			role: "branchSummary",
			summary: "branch details",
			fromId: "entry-1",
			timestamp: Date.now(),
		});

		expect(renderText(component)).not.toContain("branch details");
		clickRow(component, "[branch]");
		expect(renderText(component)).toContain("branch details");
		clickRow(component, "[branch]");
		expect(renderText(component)).not.toContain("branch details");
	});

	test("toggles a skill invocation when clicked", () => {
		const component = new SkillInvocationMessageComponent({
			name: "example-skill",
			location: "/tmp/example-skill.md",
			content: "skill details",
			userMessage: undefined,
		});

		expect(renderText(component)).not.toContain("skill details");
		clickRow(component, "[skill]");
		expect(renderText(component)).toContain("skill details");
		clickRow(component, "[skill]");
		expect(renderText(component)).not.toContain("skill details");
	});

	test.each([
		{ name: "marks a skill run without arguments", userMessage: undefined, markers: [{ row: 1, kind: "user" }] },
		{ name: "leaves the marker to the message below a skill run with arguments", userMessage: "do it", markers: [] },
	])("$name", ({ userMessage, markers }) => {
		const chat = new Container();
		chat.addChild(new Text("previous reply", 0, 0));
		chat.addChild(
			new SkillInvocationMessageComponent({
				name: "example-skill",
				location: "/tmp/example-skill.md",
				content: "skill details",
				userMessage,
			}),
		);
		chat.render(WIDTH);
		expect(chat.renderMarkers).toEqual(markers);
	});

	test("puts one prompt zone around a skill run without arguments, collapsed and expanded", () => {
		const skill = { name: "example-skill", location: "/tmp/example-skill.md", content: "skill details" };
		const component = new SkillInvocationMessageComponent({ ...skill, userMessage: undefined });
		for (const expanded of [false, true]) {
			component.setExpanded(expanded);
			component.render(WIDTH);
			const lines = component.render(WIDTH);
			expect(lines[0]!.startsWith(OSC133_ZONE_START)).toBe(true);
			expect(lines.at(-1)!.startsWith(OSC133_ZONE_END + OSC133_ZONE_FINAL)).toBe(true);
			expect(lines.join("\n").split("\x1b]133;")).toHaveLength(4);
		}

		const withArguments = new SkillInvocationMessageComponent({ ...skill, userMessage: "do it" });
		expect(withArguments.render(WIDTH).join("\n")).not.toContain("\x1b]133;");
	});

	describe("Markdown transformers", () => {
		const seen: Array<{ markdown: string; context: MarkdownTransformContext }> = [];
		const transformers: MarkdownTransformer[] = [
			(markdown, context) => {
				seen.push({ markdown, context });
				return markdown.replace("details", "transformed");
			},
		];

		test.each([
			{
				kind: "compaction summary",
				messageType: "summary",
				header: "Compacted from 1,234 tokens",
				create: () =>
					new CompactionSummaryMessageComponent(
						{ role: "compactionSummary", summary: "details", tokensBefore: 1234, timestamp: Date.now() },
						undefined,
						1,
						transformers,
						"entry-1",
					),
			},
			{
				kind: "branch summary",
				messageType: "summary",
				header: "Branch Summary",
				create: () =>
					new BranchSummaryMessageComponent(
						{ role: "branchSummary", summary: "details", fromId: "entry-0", timestamp: Date.now() },
						undefined,
						1,
						transformers,
						"entry-1",
					),
			},
			{
				kind: "skill",
				messageType: "custom",
				header: "example-skill",
				create: () =>
					new SkillInvocationMessageComponent(
						{
							name: "example-skill",
							location: "/tmp/example-skill.md",
							content: "details",
							userMessage: undefined,
						},
						undefined,
						1,
						transformers,
						"entry-1",
					),
			},
		])("runs as $messageType on expanded $kind content without Pi's header", ({ messageType, header, create }) => {
			seen.length = 0;
			const component = create();
			component.setExpanded(true);

			const rendered = renderText(component);
			expect(rendered).toContain(header);
			expect(rendered).toContain("transformed");
			expect(rendered).not.toContain("details");
			expect(seen[0]).toMatchObject({
				markdown: "details",
				context: { messageType, messageId: "entry-1" },
			});
		});
	});
});
