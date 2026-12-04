import { expect, it } from "vitest";
import { getBuiltinModel } from "../src/providers/all.ts";

it("exposes GLM-5.3-Flash on the China Coding Plan catalog", () => {
	const model = getBuiltinModel("zai-coding-cn", "glm-5.3-flash");

	expect(model).toMatchObject({
		id: "glm-5.3-flash",
		provider: "zai-coding-cn",
		api: "openai-completions",
		baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0 },
		contextWindow: 1000000,
		maxTokens: 131072,
		compat: {
			maxTokensField: "max_tokens",
			thinkingFormat: "zai",
			zaiToolStream: true,
		},
	});
});

it("uses API-equivalent reference costs for Coding Plan models", () => {
	expect(getBuiltinModel("zai", "glm-5.2").cost).toEqual({
		input: 1.4,
		output: 4.4,
		cacheRead: 0.26,
		cacheWrite: 0,
	});
	for (const provider of ["zai", "zai-coding-cn"] as const) {
		expect(getBuiltinModel(provider, "glm-5.3").cost).toEqual({
			input: 1.4,
			output: 4.4,
			cacheRead: 0.26,
			cacheWrite: 0,
		});
	}
	// zai glm-5-turbo carries the turbo price point previously covered by coding-plan glm-5v-turbo
	expect(getBuiltinModel("zai", "glm-5-turbo").cost).toEqual({
		input: 1.2,
		output: 4,
		cacheRead: 0.24,
		cacheWrite: 0,
	});
	// GLM-5.4 gained an API price point on models.dev (previously zero-cost)
	for (const provider of ["zai", "zai-coding-cn"] as const) {
		expect(getBuiltinModel(provider, "glm-5.4").cost).toEqual({
			input: 1.4,
			output: 4.4,
			cacheRead: 0.26,
			cacheWrite: 0,
		});
	}
});

it("keeps zero costs for Coding Plan models without a matching API price", () => {
	const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

	expect(getBuiltinModel("zai", "glm-5.2-highspeed").cost).toEqual(zeroCost);
	expect(getBuiltinModel("zai", "glm-5.3-highspeed").cost).toEqual(zeroCost);
});
