import { Container, ScrollView } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { jumpToMarker, type MarkerJumpDirection } from "../src/modes/interactive/hummin-marker-jump.ts";

interface TranscriptLayout {
	/** Kind and content row of each marker. */
	markers: Array<[kind: string, contentRow: number]>;
	contentHeight: number;
	viewportHeight: number;
}

function createTranscript(layout: TranscriptLayout): ScrollView {
	const transcript = new ScrollView(new Container(), { follow: "end" });
	transcript.updateLayout(layout.contentHeight, layout.viewportHeight, () => {});
	transcript.scrollbarMarkers = layout.markers.map(([kind, contentRow]) => ({ kind, contentRow }));
	return transcript;
}

function press(transcript: ScrollView, direction: MarkerJumpDirection, times: number): number[] {
	return Array.from({ length: times }, () => {
		jumpToMarker(transcript, direction);
		return transcript.scrollTop;
	});
}

const shortTurns: TranscriptLayout = {
	markers: [
		["user", 0],
		["turnEnd", 4],
		["user", 20],
		["turnEnd", 24],
		["user", 40],
		["turnEnd", 44],
	],
	contentHeight: 60,
	viewportHeight: 10,
};

const longTurns: TranscriptLayout = {
	markers: [
		["user", 0],
		["turnEnd", 100],
		["user", 101],
		["turnEnd", 200],
		["user", 201],
		["turnEnd", 230],
	],
	contentHeight: 231,
	viewportHeight: 40,
};

const systemMessages: TranscriptLayout = {
	markers: [
		["user", 0],
		["system", 15],
		["system", 30],
		["turnEnd", 35],
	],
	contentHeight: 60,
	viewportHeight: 10,
};

describe("jumpToMarker", () => {
	it.each([
		{
			name: "every prompt, not turn ends already on its screen",
			layout: shortTurns,
			next: [20, 40],
			previous: [40, 20, 0],
		},
		{
			name: "the end of turns taller than the viewport",
			layout: longTurns,
			next: [61, 101, 161, 191],
			previous: [161, 101, 61, 0],
		},
		{ name: "system messages", layout: systemMessages, next: [15, 30], previous: [30, 15, 0] },
		{ name: "nothing without markers", layout: { ...shortTurns, markers: [] }, next: [0], previous: [50] },
	])("stops at $name", ({ layout, next, previous }) => {
		const transcript = createTranscript(layout);
		// One press past the last stop stays there.
		expect(press(transcript, "previous", previous.length + 1)).toEqual([...previous, previous.at(-1)]);

		transcript.scrollTo(0);
		expect(press(transcript, "next", next.length + 1)).toEqual([...next, next.at(-1)]);
	});

	it.each<{ name: string; layout: TranscriptLayout; direction: MarkerJumpDirection; following: boolean }>([
		{
			name: "keeps following the end when there is no later marker",
			layout: { ...shortTurns, markers: [...shortTurns.markers, ["user", 55]] },
			direction: "next",
			following: true,
		},
		{
			name: "keeps following the end when the content fits the viewport",
			layout: { markers: [["turnEnd", 8]], contentHeight: 9, viewportHeight: 40 },
			direction: "previous",
			following: true,
		},
		{ name: "stops following the end when it moves up", layout: shortTurns, direction: "previous", following: false },
	])("$name", ({ layout, direction, following }) => {
		const transcript = createTranscript(layout);
		jumpToMarker(transcript, direction);
		expect(transcript.isFollowingEnd).toBe(following);
	});
});
