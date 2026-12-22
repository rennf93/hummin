# Upstream sync ledger, 2026-12-22

Internal working document. Not in mkdocs nav, does not ship to the docs site.

**The next sync starts after upstream `44c44ee218`.** Every upstream commit up to there is decided: `2126569de4..44c44ee218`, reviewed against Hummin `597365b4c5`.

Of 111 approved picks, 108 landed as their own commit (`git cherry-pick -x`), 1 was folded into another commit and 2 were dropped. The model data commit also carries 12efcedeb1 (Radius default model) and the `packages/ai` test part of 4286007799.

## Where the 6,600 commits went

| commits | what | decision |
|---|---|---|
| 194 | touch a core package | listed below, one by one |
| 17 | same patch already in Hummin (compared with `git patch-id`) | have |
| 554 | touch `packages/{chord,durable,env,evals}`, no core package | skipped: these packages stay frozen |
| 5,473 | touch only `apps/`, or `apps/` and those packages | skipped: Hummin does not ship the upstream apps |
| 84 | touch only `.github/` | skipped: Hummin has its own workflows |
| 71 | repo files (git hooks, AGENTS.md, Nix pin, build and check scripts) | skipped |
| 207 | merges | nothing of their own |

Where a pick also changed `apps/` or a frozen package, only the core half landed.

## Hummin code to keep when picking

- `edit`, `find`, `grep`, `ls` and `read` resolve paths with `ctx?.cwd && !customCwd ? ctx.cwd : cwd`. Upstream has `ctx?.cwd || cwd`, which ignores a custom cwd.
- Codemode passes `sessionId` to `classify()` and `generateImages()` (`extensions/codemode/execute.ts`).
- Codemode scripts run as `fn()` without parameters, so a script can declare its own `tools` or `console` (`runtime/prelude-source.ts`, `runtime/vm.ts`).
- `protocol` stays a documented MCP server field (`core/mcp-servers.ts`).
- The default `https://pi.dev` model catalog stays off, so catalog tests need another address.
- A new upstream setting needs a category in `hummin-settings.ts`.
- A catalog change needs `npm run generate:models` in the same commit. `check:model-data` checks structure only, it does not notice a missing model.

## TAKE: A models+providers (27)

| commit | date | outcome | subject |
|---|---|---|---|
| 9a81563766 | 2026-12-01 | picked | feat(ai): rename chat image API to openrouter-chat-images |
| c80b089fb2 | 2026-12-01 | picked | feat(ai): add openrouter-images API for POST /images |
| a523974e31 | 2026-12-01 | picked | fix(coding-agent): migrate saved OpenRouter image models |
| 255dfbaa17 | 2026-12-01 | picked | test(ai): replace retired google/gemini-2.5-flash in OpenRouter tests |
| 9c05332cf4 | 2026-12-02 | dropped: our test already asserts that price | fix(ai): update glm-5.4 Coding Plan price in test |
| 4240517b50 | 2026-12-02 | picked | fix(ai): send non-strict tools to Groq (#12782) |
| f9570df6cf | 2026-12-02 | picked | fix(ai): send DeepSeek mid-conversation system messages in place for Flash, not V4 Pro |
| d4464a67e6 | 2026-12-04 | picked | fix(ai): reject a custom fetch in the Bedrock adapter instead of ignoring it (#12822) |
| ab8525f0c6 | 2026-12-05 | picked | fix(ai): the context overflow test names OpenRouter's mistralai/mistral-large-2512 (ERNDL-1537) |
| 66a6359c8c | 2026-12-09 | picked | fix(ai): test an OpenCode Claude model that upstream still lists (claude-sonnet-4-5 is gone) |
| b178f4d371 | 2026-12-10 | picked | fix(ai,coding-agent): fix CI after upstream catalog and settings changes |
| 0483b4a8b3 | 2026-12-10 | picked | fix(ai): drop GitHub Copilot kimi-k3 from catalog tests |
| 4377bdf8cc | 2026-12-11 | picked | feat(ai): let Anthropic OAuth requests keep tool names (#13015) |
| 25e80e2cc1 | 2026-12-11 | picked | fix(env,ai,coding-agent): four tests that failed CI at random, one of them a daemon bug |
| 1685f685f9 | 2026-12-11 | picked | fix(ai): allow thinking off and cap toggle-only thinking on Qwen Token Plan (#13023) |
| 03808d77c7 | 2026-12-11 | picked | feat(ai): add GPT-6.3 Astra |
| 7175d0663e | 2026-12-12 | folded into the model data commit | fix(ai,coding-agent): fix CI after upstream catalog and settings changes (#13058) |
| 49f07ad832 | 2026-12-12 | picked | fix(ai): z.ai tests use the GLM models models.dev still lists |
| c2a95128ed | 2026-12-14 | picked | feat(ai): built-in model data's generation time from its manifest alone (ERNDL-1730) |
| 6744d7d57f | 2026-12-15 | picked | test(ai): the Cloudflare AI Gateway's Anthropic BYOK case takes the gateway's cheapest anthropic-messages model with thinking from the catalog, not claude-sonnet-4-5 by name, which a regenerated catalog drops |
| 55477557bc | 2026-12-15 | picked | fix(ai): drop catalog corrections for models upstream no longer lists (#13223) |
| ab4f5645a9 | 2026-12-18 | picked | fix(ai,coding-agent): set Gemini API flags in the catalog, not from the model ID |
| 559d3127f2 | 2026-12-18 | picked | fix(ai,coding-agent): take Gemini rolling aliases from their own models.dev entries |
| f857079714 | 2026-12-18 | picked | fix(ai): keep the catalog generator off the Google API runtime |
| f187ebbdda | 2026-12-18 | picked | test(ai): fail when the catalog generator loads another workspace package |
| d115dd4976 | 2026-12-21 | picked | feat(ai): add Claude Opus 5.6 and Sonnet 5.6 |
| 0f4cef67ba | 2026-12-21 | picked | fix(ai): handle Claude 5.6 strict tool rejections and schema_enforcement_failed |

## TAKE: B llama.cpp+model picker (10)

| commit | date | outcome | subject |
|---|---|---|---|
| b18a40411b | 2026-12-01 | picked | simplify llama.cpp setup guide (#12005) |
| b1f64e1284 | 2026-12-01 | picked | show unloaded llama.cpp models in `/model` when autoload is enabled (#12730) |
| 7fd39454b4 | 2026-12-01 | picked | fix(coding-agent): use llama.cpp context_length for unloaded models (#12736) |
| b010ca7f05 | 2026-12-07 | picked | fix(coding-agent): refresh the llama.cpp catalog from LLAMA_BASE_URL without a stored credential (#12903) |
| 93b64ba7fd | 2026-12-08 | picked | feat(ai,tui,coding-agent): rank and label models; list llama.cpp presets above cache copies and drafts (#12926) |
| 1de78bdf0c | 2026-12-09 | picked | fix(coding-agent): follow-ups to model rank and label (#12926) |
| 266d816b65 | 2026-12-11 | picked | fix(coding-agent): offer llama.cpp template effort levels and keep thinking for sleeping and unloaded models (#12992) |
| 6e65e748cd | 2026-12-11 | picked | fix(coding-agent): send llama.cpp effort levels with enable_thinking in chat_template_kwargs (#12994) |
| d88ca8666c | 2026-12-19 | picked | fix(agent): preserve scoped model availability |
| 4a3cb6112b | 2026-12-19 | picked | fix(agent): drop stale models on scoped refresh |

## TAKE: C TUI speed+input (22)

| commit | date | outcome | subject |
|---|---|---|---|
| 84eddd7bb8 | 2026-12-01 | picked | fix(tui,coding-agent): decode shifted and CSI-u printable keys in Input and /tree search (#12728) |
| 4c13cc0047 | 2026-12-01 | picked | fix(tui): terminate fd options with -- before @ file autocomplete queries (#12720) |
| 8dfd53c835 | 2026-12-01 | picked | fix(tui,coding-agent): Shift+Backspace/Delete in Input and /tree, printable keys in p2 and examples (#12740) |
| 1b1a700691 | 2026-12-09 | picked | fix(tui): include box drawing in simple width fast path (#12883) |
| f42e28a06d | 2026-12-10 | picked | fix(tui): lex only changed blocks' inline text while Markdown streams (#12982) |
| 70c123c53e | 2026-12-11 | picked | fix(tui): skip Intl.Segmenter for standalone characters in wrap, truncate and compositing (#12990) |
| c4c99adbc7 | 2026-12-11 | picked | fix(tui): reuse unchanged rows above the screen in regular-mode frames (#12991) |
| 7d0211f53a | 2026-12-12 | picked | fix(tui,coding-agent): insert @-completed files as plain paths, keep @ in tool paths (#13028) |
| 06e5d1f818 | 2026-12-12 | picked | fix(coding-agent): skip the Mermaid lex for text without a Mermaid block (#13056) |
| 9a8fec8ade | 2026-12-12 | picked | fix(tui): forget a removed completion trigger on submit, replaced text, history and undo |
| daedfce412 | 2026-12-12 | picked | fix(tui): space out expensive content frames by their recent cost (#13053) |
| 119d5c9e15 | 2026-12-12 | picked | fix(tui,coding-agent): only style Markdown links the terminal can open |
| 771646c50f | 2026-12-12 | picked | fix(tui): share one cached editor layout between cursor movement and rendering (#13054) |
| 0bad8ee514 | 2026-12-12 | picked | fix(tui): keep at most 1,000 undo steps in Editor and Input (#13059) |
| cd45ff1aa1 | 2026-12-12 | picked | fix(tui,coding-agent): stop unchanged components from costing work on every frame (#13060) |
| a8dce15a0d | 2026-12-12 | picked | fix(tui,coding-agent): stop Box sampling its background on every frame (#13061) |
| 8016c22988 | 2026-12-12 | picked | fix(tui): join nested plain containers once, at the outermost container (#13064) |
| 8577533cf1 | 2026-12-13 | picked | fix(tui,coding-agent): larger visibleWidth cache, keep the session name between frames (#13078) |
| 68caa28ecf | 2026-12-16 | picked | fix(coding-agent): show the full transcript while Ctrl+G opens an external editor in fullscreen mode |
| 07404b38ef | 2026-12-18 | picked | fix(tui): keep the scroll position when the terminal width changes in fullscreen (#13299) |
| b60ee7a4c1 | 2026-12-18 | picked | fix(tui): rank a model word followed by its version at that word in fuzzy search (#13302) |
| f2fd9fe4f8 | 2026-12-18 | picked | fix(tui): simplify fuzzy alignment retries into one anchored pass |

## TAKE: D MCP (14)

| commit | date | outcome | subject |
|---|---|---|---|
| 9171697c0d | 2026-12-01 | picked | feat(mcp,coding-agent): publish a JSON schema for mcp.json (#12706) |
| 268d21d131 | 2026-12-01 | picked | fix(ai,mcp,p2): close browser connections left open when loopback servers close (#12744) |
| 5f0cb2d3cf | 2026-12-04 | picked | fix(coding-agent): map pi-mcp/config-schema in the examples tsconfig (#12819) |
| 99b4e678ea | 2026-12-09 | picked | fix(mcp): StdioTransport ends the process group of a server that exited on its own |
| 22444492a9 | 2026-12-09 | picked | fix(mcp): OAuthCallbackServer answers 400 to a request target that is no URL |
| 11fa0516c3 | 2026-12-10 | picked | fix(mcp): end StdioTransport.close() at its deadline when pipes stay open (#12979) |
| 4c09e24e7b | 2026-12-10 | dropped: fixed here before, in PR 42 | fix(coding-agent): wait for the held refresh lock before the cancelled sign-in test starts |
| 06034b1552 | 2026-12-10 | picked | fix(mcp): kill stdio server trees on Windows when the host exits without closing them (#12980) |
| 05ef087bcc | 2026-12-15 | picked | feat(mcp): sign-in and the auth provider take a fetch (ERNDL-1823) |
| d1c51309ef | 2026-12-17 | picked | feat(coding-agent): name the file in read's image results (#13298) |
| cce88ce417 | 2026-12-17 | picked | feat(durable,mcp): name the source of image results (#13300) |
| 502cda253f | 2026-12-17 | picked | fix(mcp): revert the URI label before embedded image resources |
| 4286007799 | 2026-12-19 | picked | fix(ai,coding-agent): fix main CI (removed OpenRouter model, flaky MCP OAuth port test) (#13359) |
| 39e6cd7da1 | 2026-12-19 | picked | fix(mcp): loading the package no longer loads undici: the OAuth callback server requires node:http, whose ES module facade read its lazy WebSocket getters (about 20 ms of every p4 session worker's start) |

## TAKE: E CLI fixes (19)

| commit | date | outcome | subject |
|---|---|---|---|
| fad055892e | 2026-12-02 | picked | fix(coding-agent): copy skill name and description so SKILL.md is not retained (#12781) |
| e1efbcd64d | 2026-12-02 | picked | fix(coding-agent): resolve auth print --model for env and models.json keys (#12783) |
| 30cbe55a2c | 2026-12-02 | picked | docs(coding-agent): note that Pi ignores skill allowed-tools (#12784) |
| 49e0b00656 | 2026-12-03 | picked | feat(coding-agent): let extensions record usage with pi.appendUsage() |
| c789be9530 | 2026-12-04 | picked | fix(coding-agent): don't install or update-check project autoload:false deltas over global packages (#12817) |
| 2fffbca540 | 2026-12-04 | picked | fix(coding-agent): warn when keybindings.json cannot be parsed (#12818) |
| ef2c4592f0 | 2026-12-09 | picked | fix(coding-agent): exported session header counts all usage (#12763) |
| 152dcc78f7 | 2026-12-10 | picked | fix(coding-agent): keep a Bun launcher shebang across bun self-updates |
| 2643affb76 | 2026-12-11 | picked | fix(coding-agent): the #11613 regression test writes its ticks from one process |
| d71e7d693e | 2026-12-11 | picked | fix(coding-agent): compare served model IDs in cache miss detection (#13024) |
| ef78485a9d | 2026-12-11 | picked | fix(coding-agent): dedupe paths by real path and platform casing (#13027) |
| f083a529f3 | 2026-12-13 | picked | fix(coding-agent): stop ssh prompting over the TUI in the package update check (#13081) |
| 7c02f8a91f | 2026-12-13 | picked | fix(coding-agent): keep OAuth refreshes of a replaced session's model runtime at exit (#13085) |
| 7df308e0b2 | 2026-12-13 | picked | houskape@gmail.com |
| e89292e28a | 2026-12-13 | picked | feat(coding-agent): turn off PowerShell 7 telemetry for powershell tool commands (#13102) |
| f710a8ba58 | 2026-12-13 | picked | fix(coding-agent): keep the shell found on Windows while its file exists (#13103) |
| ebc716c24d | 2026-12-16 | picked | fix(coding-agent): auth-storage's test runs isolated; a bash truncation test checks for line-4001, not 4001 |
| ab8c492427 | 2026-12-19 | picked | fix(coding-agent): drop token counts from thinking level descriptions (#13372) |
| e700f9933a | 2026-12-19 | picked | fix(coding-agent): mark the top of the chat after a live compaction (#13381) |

## TAKE: F file-tool path lookup (5)

| commit | date | outcome | subject |
|---|---|---|---|
| 74be1a0143 | 2026-12-13 | picked | fix(coding-agent): tool paths keep Unicode spaces; reads try the path as written first (ERNDL-1783) |
| 0eff2eb149 | 2026-12-13 | picked | fix(coding-agent): tool path lookup by existence, in queue order, abortable (ERNDL-1783) |
| b6ec420980 | 2026-12-13 | picked | fix(coding-agent): one lookup rule for every file tool (ERNDL-1783) |
| 53128d97f5 | 2026-12-13 | picked | fix(coding-agent): file URL forms round-trip; findFile stops on abort (ERNDL-1783) |
| ef38d6842d | 2026-12-13 | picked | fix(durable,coding-agent): derive the form count from forms itself (ERNDL-1783) |

## SKIP: Google AI Ultra plan (2)

| commit | date | subject |
|---|---|---|
| e456b5e5da | 2026-12-09 | Google AI Ultra plan (#12614) |
| a2f9e2d7d2 | 2026-12-18 | feat(ai,coding-agent): add Gemini Helium to Google AI Ultra and make it the default |

## TAKE: codemode tool discovery (10)

| commit | date | outcome | subject |
|---|---|---|---|
| 41579bb079 | 2026-12-07 | picked | feat(codemode): shared tool discovery with api() |
| 3775f0fa27 | 2026-12-07 | picked | feat(mcp): declarability check, titled content blocks, better summaries |
| 4d1a0f0fa4 | 2026-12-07 | picked | feat(coding-agent): codemode lists namespaces and points to api() |
| 4b2431df36 | 2026-12-07 | picked | feat(codemode): name namespaced tools <noun>__<verb> in p2 and p4 |
| e296be6ff9 | 2026-12-07 | picked | docs(codemode): api() finds notes__list, not notes_list |
| 3b308631dd | 2026-12-07 | picked | feat(codemode): say what offered tools resolve to in scripts, resolve names without case |
| d3a56cf947 | 2026-12-11 | picked | feat(codemode,coding-agent): pending namespaces for tools that arrive late |
| c97567e53d | 2026-12-16 | picked | fix(agent,coding-agent,durable): tell the model to call script-only tools from codemode |
| 18a1212c1d | 2026-12-16 | picked | fix(codemode): allow a clean Bun exit without an exit event in worker tests |
| e5d29bdc41 | 2026-12-18 | picked | fix(coding-agent): the codemode description says scripts have no Node or browser APIs |

## TAKE: decision models (4)

| commit | date | outcome | subject |
|---|---|---|---|
| f6b8d974f4 | 2026-12-03 | picked | feat(ai,coding-agent): add OpenCode Zen and Go decision models |
| 1a6fcaeb09 | 2026-12-03 | picked | feat(ai,coding-agent): add Baseten decision models |
| b5e9aa67f9 | 2026-12-15 | picked | feat(ai): add Cloudflare's Clef 2 decision model to Workers AI (#13222) |
| dbbee5c8d2 | 2026-12-16 | picked | feat(coding-agent): decision and image models in models.json (#13224) |

## SKIP: model name in system prompt (2)

| commit | date | subject |
|---|---|---|
| 9a71cb5697 | 2026-12-10 | feat(coding-agent): name the model in the system prompt (#12969) |
| ab248388f6 | 2026-12-11 | fix(coding-agent): name the current model in the prompt extensions see after a model switch |

## SKIP: Radius / Pi product (17)

| commit | date | subject |
|---|---|---|
| 12efcedeb1 | 2026-12-10 | chore(radius): default to deepseek-v4.1-flash |
| cc2a1db91a | 2026-12-10 | feat(coding-agent): add a one-time Pi to Radius intro |
| 574ed1e87e | 2026-12-10 | feat(coding-agent): draw "free usage" in the Radius intro in rainbow colors |
| cd900da2b6 | 2026-12-11 | fix(coding-agent): disable the one-time Pi to Radius intro |
| a777bd5ff2 | 2026-12-13 | feat(ai): login flows can let the app catch the browser's redirect, name a default choice, and bind Radius credentials and catalogs to their gateway |
| 72e6db45af | 2026-12-13 | fix(ai,coding-agent): drop the unreachable Radius legacy catalog import and update its tests (main CI red since a777bd5ff) |
| 3770d41ce0 | 2026-12-15 | feat(ai,p4): OpenRouter and Radius logins show their account's own model list, and Refresh (ERNDL-1730) |
| 13002ed29b | 2026-12-16 | feat(p4): the model provider interface's version 5 binds a request to its model's definition; built-in kinds 8 are configurable (Configure, Sign in), their models composed with their configuration, the worker's requests bound at dispatch (ERNDL-1422) |
| cd55b232b7 | 2026-12-17 | feat(ai): one Pi-themed OAuth landing page for every p4 sign-in return |
| 6690c06daf | 2026-12-18 | refactor(agent): extract billing label |
| fae6210425 | 2026-12-18 | feat(agent): show Radius membership or PAYG label |
| 9bd17161ea | 2026-12-18 | docs(agent): clarify Radius billing label semantics |
| 5262a58d0e | 2026-12-18 | feat(agent): warn on Radius PAYG overflow |
| 1d39ee3688 | 2026-12-18 | feat(ai): name the app's product on Radius sign-in |
| 1b602e5b5f | 2026-12-19 | feat(agent): support provider model defaults |
| 26b1a22625 | 2026-12-21 | docs(pi-roam): p4 in comments, docs, test names and messages is Pi Roam; test plugin names roam-* (ERNDL-1192) |
| 1fdd6b30f2 | 2026-12-21 | feat(agent): honor the Radius model default |

## SKIP: User-Agent client token (2)

| commit | date | subject |
|---|---|---|
| ad224e7303 | 2026-12-16 | feat: append client token to User-Agent |
| aaf8155f37 | 2026-12-21 | fix(ai,coding-agent): send the User-Agent client token to first-party services only |

## SKIP: changelog or app only (15)

| commit | date | subject |
|---|---|---|
| 0b251093e1 | 2026-12-01 | docs(coding-agent): changelog for llama.cpp unloaded models in /model (#12730) |
| c4c688a118 | 2026-12-01 | docs(tui,coding-agent): changelog for printable key decoding in Input and /tree search |
| abd4511f47 | 2026-12-01 | docs(tui): changelog for leading-hyphen @ autocomplete queries |
| 2b96b1b8b0 | 2026-12-02 | docs(ai,coding-agent): changelog audit since v1.7.0 |
| a67fa4f204 | 2026-12-03 | fix(coding-agent): compare resolved paths in the clone-in-another-cwd test so it passes on macOS |
| f4704ad1b7 | 2026-12-03 | docs(coding-agent): add pi.appendUsage() to New Features |
| 228040fea5 | 2026-12-03 | docs(coding-agent): changelog entry for Input.setValue undo fix in dialogs |
| d17d71a29d | 2026-12-03 | fix(ai): drop Qwen Token Plan models models.dev now marks deprecated from test expectations |
| 15b1f16202 | 2026-12-09 | docs(ai,coding-agent): changelog audit since v1.8.0: missing entries and New Features |
| 85ee63c864 | 2026-12-09 | docs(coding-agent): changelog for exported session usage totals |
| 3bd15837b0 | 2026-12-10 | docs(coding-agent): changelog audit, Radius new features entry, tui width fix duplicated |
| 67e94972d3 | 2026-12-11 | docs(ai,coding-agent): changelog audit for unreleased changes |
| 04e745fd1e | 2026-12-11 | docs(ai,tui,coding-agent): PR attribution in unreleased changelog entries |
| 5d4fab5bce | 2026-12-12 | feat(p4): page stand-ins, /v1/testing/page: a plugin's page components and hooks in jsdom against a stand-in server (ERNDL-1735) |
| 85a216b850 | 2026-12-21 | docs(coding-agent): audit changelog since v1.10.0, add New Features |

## SKIP: release bookkeeping (10)

| commit | date | subject |
|---|---|---|
| 867444aa64 | 2026-12-03 | Release v1.8.0 |
| ed16d8ed9e | 2026-12-03 | Add [Unreleased] section for next cycle |
| 1a6ac0bd5f | 2026-12-09 | Release v1.9.0 |
| 1d2575f78c | 2026-12-09 | Add [Unreleased] section for next cycle |
| 85d8aa1104 | 2026-12-10 | Release v1.9.1 |
| cf17cd677b | 2026-12-10 | Add [Unreleased] section for next cycle |
| 23b38e60d3 | 2026-12-11 | Release v1.10.0 |
| 2a3fa0c606 | 2026-12-11 | Add [Unreleased] section for next cycle |
| 968e93846b | 2026-12-21 | Release v1.11.0 |
| f41a711ad8 | 2026-12-21 | Add [Unreleased] section for next cycle |

## SKIP: reverted upstream (6)

| commit | date | subject |
|---|---|---|
| 356d346e48 | 2026-11-28 | feat(mcp,coding-agent): support the stateless MCP protocol 2026-07-28 |
| d9ebb41259 | 2026-11-28 | Revert "feat(mcp,coding-agent): support the stateless MCP protocol 2026-07-28" |
| 1174d0a046 | 2026-12-07 | feat(ai): enforce supportsTemperature across chat APIs and gateways |
| 699e93dfef | 2026-12-09 | Revert "feat(ai): enforce supportsTemperature across chat APIs and gateways" |
| c9ba60c42f | 2026-12-19 | fix(agent): respect provisional model filters |
| d3d2cd11d7 | 2026-12-19 | revert(agent): undo provisional model filtering |

## SKIP: same or newer version here (2)

| commit | date | subject |
|---|---|---|
| 21c0fea6e7 | 2026-12-02 | Bump cross-spawn to 7.1.2 for GHSA-ghv9-86vm-4v8m (#12780) |
| 1808cda605 | 2026-12-03 | fix(coding-agent): update minimatch to 11.0.9 |

## SKIP: upstream test/build tooling (5)

| commit | date | subject |
|---|---|---|
| 3e45314196 | 2026-12-12 | feat: run every package's vitest suite as one run |
| e8cc12fd14 | 2026-12-15 | fix: update deps with npm audit advisories, deny dependency install scripts |
| 6def70462c | 2026-12-15 | fix: npm run check covers p4 and takes ~3.5 s warm instead of ~21 s; TypeScript 7.1.1-rc |
| 9f0e964165 | 2026-12-15 | test(coding-agent): test files share workers (isolate: false) unless they mock modules or need fresh module state |
| c807bc50a0 | 2026-12-15 | test(chord,durable): test files share workers too (isolate: false), as coding-agent's |

## HAVE: picked in PR 62 (22)

| commit | date | subject |
|---|---|---|
| 1ee6281d56 | 2026-11-28 | fix(ai): Baseten test no longer names GLM-5.2-Fast, which the live model listing dropped |
| a8b6c73dc5 | 2026-11-28 | fix(ai): image models test allows image models of other providers (Radius) beside OpenRouter's |
| 981a5ee961 | 2026-11-28 | feat(mcp): Mcp 2026 07 28 Support (#12652) |
| d87e3273f1 | 2026-11-29 | fix(tui): use 256 colors under GNU screen despite an inherited COLORTERM |
| 57310f8ce8 | 2026-11-29 | feat(mcp): hooks for MCP extensions on the stateless revision |
| b9aae35961 | 2026-11-29 | fix(ai): keep Codex WebSocket continuation when max output tokens change |
| 0e2fa0b813 | 2026-11-30 | fix(codemode): pass sessionId to classifier and image model calls |
| a9ee7a3580 | 2026-11-30 | fix(ai): preserve reasoning_details signatures |
| db5ee1b18e | 2026-11-30 | fix(ai): retry native Google MALFORMED_RESPONSE stops |
| 4bd98dd630 | 2026-11-30 | fix(ai): narrow OpenRouter empty-stop retries to MALFORMED_RESPONSE |
| 1f4c30ba17 | 2026-11-30 | docs(tui): changelog for quoted list and block colors |
| b52bd73ef5 | 2026-11-30 | docs: changelog for prefilled Input cursor fix (#12677) |
| 1baa42441c | 2026-11-30 | fix(tui): Input.setValue is an undo step and ends the current edit |
| e2e8a4fb23 | 2026-11-30 | fix(ai): detect OpenCode Go body size limit as context overflow (#12700) |
| 12a7ca7ee5 | 2026-11-30 | fix(coding-agent): summarize the selected prompt when navigating the tree (#12577) |
| 9063e9d1f0 | 2026-11-30 | fix(coding-agent): keep the custom session directory instead of guessing it from paths (#12702) |
| 402b2134e4 | 2026-11-30 | fix(coding-agent): clean up and explain the exit when the terminal is lost (#12701) |
| 4b9d057f07 | 2026-11-30 | fix(coding-agent): pass Windows bash commands in an environment variable (#12369) |
| c0b022eb17 | 2026-12-01 | fix(coding-agent): queue a prompt into a run another prompt started meanwhile (#12708) |
| 19ad9ba80a | 2026-12-01 | docs(coding-agent): changelog for codemode tools/console shadowing fix (#11878) |
| 8c2da72c0f | 2026-12-01 | docs(ai): changelog for Bedrock token throttle retry (#12574) |
| a5b95c1218 | 2026-12-01 | fix(ai,coding-agent): update tests and defaults for removed catalog models |
