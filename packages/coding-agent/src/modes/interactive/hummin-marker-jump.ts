import type { ScrollView } from "@earendil-works/pi-tui";
import { theme } from "./theme/theme.ts";

export type MarkerJumpDirection = "previous" | "next";

/** Scrollbar marker colors by marker kind (evaluated lazily so theme switches apply). */
export const SCROLLBAR_MARKER_STYLES: Record<string, (text: string) => string> = {
	user: (text) => theme.fg("accent", text),
	system: (text) => theme.fg("muted", text),
	turnEnd: (text) => theme.fg("dim", text),
};

/**
 * Scroll positions the jumps stop at. A prompt or system message is aligned to the viewport top. A turn end is aligned
 * to the bottom, and is a stop only when its turn is too tall to be on the same screen as the message above it.
 */
function markerStops({ scrollbarMarkers, viewportHeight, maxScrollTop }: ScrollView): number[] {
	const messageRows = scrollbarMarkers.filter(({ kind }) => kind !== "turnEnd").map(({ contentRow }) => contentRow);
	const turnEndTops = scrollbarMarkers
		.filter(({ kind }) => kind === "turnEnd")
		.map(({ contentRow }) => contentRow - viewportHeight + 1)
		.filter((top) => !messageRows.some((row) => row >= top && row < top + viewportHeight));
	return [...messageRows, ...turnEndTops].map((top) => Math.max(0, Math.min(maxScrollTop, top)));
}

/** Scroll to the nearest stop before or after the current position. */
export function jumpToMarker(transcript: ScrollView | undefined, direction: MarkerJumpDirection): void {
	if (!transcript) {
		return;
	}
	const { scrollTop } = transcript;
	const stops = markerStops(transcript).filter((top) =>
		direction === "previous" ? top < scrollTop : top > scrollTop,
	);
	if (stops.length === 0) {
		return;
	}
	transcript.scrollTo(direction === "previous" ? Math.max(...stops) : Math.min(...stops), { disableFollow: true });
}
