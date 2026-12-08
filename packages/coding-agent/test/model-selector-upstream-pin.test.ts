import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const LAST_REVIEWED_UPSTREAM_SHA = "93b64ba7fd";
const PINNED_SHA256 = "98f3340383ed9899696c4d81097adce895387c3894189471c6940a2b8ed6c318";

it("model-selector.ts still matches the reviewed upstream copy", () => {
	const file = join(import.meta.dirname, "../src/modes/interactive/components/model-selector.ts");
	const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
	expect(
		actual,
		`upstream changed the shadowed model-selector.ts; review \`git log -p ${LAST_REVIEWED_UPSTREAM_SHA}..upstream/main -- packages/coding-agent/src/modes/interactive/components/model-selector.ts\`, port relevant changes into hummin-model-selector.ts, then update the pinned hash and the last-reviewed upstream sha in this test.`,
	).toBe(PINNED_SHA256);
});
