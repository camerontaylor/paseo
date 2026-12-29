# Fork changelog

Fork-local release notes. Upstream `CHANGELOG.md` is never touched; entries here
record fork-only decisions and releases. See
[the archived release-channel plan](https://github.com/camerontaylor/agents/blob/cd412623d27b7f46ad2d7be5aa3fe782c0938947/docs/paseo-fork/archive/fork/plans/ralplan-fork-release-channel.md) for the plan of record.

## Unreleased

Remove side conversations from the fork. Layout restore drops saved side
conversation tabs, and the daemon returns a correlated error for older clients
that still request a side conversation. The wire shims that keep older frames
parsing are dated: remove after 2027-06-01.

## 0.22.4 base decision — 2026-12-26

Merge upstream `v0.22.4` (`ac5c2cdf1`) into committed custom `1afeefe6b`; merge base
`2373f8ad8`. 118 conflicted files, 250 hunks.

**Carries upstream has taken over, now deleted from the fork:**

- The permission-notice grace period. Upstream's #12625 is the same behaviour, and #13335
  renamed `agent/finish-subscriptions/` to `agent/agent-subscriptions/`, so the fork's
  `observation.ts`, `observation-stream.ts` and `observation-buffer.ts` edits go with it.
  `public-docs/plugins/hooks.md` went the same way: its paragraph is now in
  `public-docs/reference/plugins.md`, upstream's own words.
- Recently closed tabs. #13152 ships reopen (`Cmd/Ctrl+Shift+T`), an undo toast and
  archived agents in the + menu, so `workspace-recent-agents-menu.tsx`,
  `workspace-tabs/recently-closed.ts` and the `workspace.tabs.actions.recentlyClosed`
  key in all nine locales are gone.
- The force-stop ledger. #12505 landed it upstream; only the fork's position and its
  `pendingReplacement` reset differed, so `cancelRun` is upstream's now.
- Android Markdown table selection. #13466 made cells selectable through a shared
  `createSelectionActionModeCallback`, which also carries copy and copy-as-Markdown, so
  the fork's hand-rolled `ActionMode.Callback` in `TableContainerView.kt` is deleted.
  Its `copyTable()` helpers stay for the non-selectable long-press menu.
- `forceSettleTimedOutRun`. Both sides extracted the same helper; the fork's copy is kept
  because it logs the ACP session id, and upstream's duplicate is removed.

**Reworked instead of carried:**

- `pendingReplacement` became upstream's `pendingTurnClaim` (`"replacement" |
  "queued_follow_up" | null`). The fork's `pendingProviderWork`, which tracks work the
  vendor started, is orthogonal and rides beside it: busy checks read
  `pendingTurnClaim !== "replacement" && !pendingProviderWork`, and the idle transition in
  `onPendingProviderWork` reads `!pendingTurnClaim`, since a queued follow-up is also
  unfinished work.
- Paseo MCP wiring left `prepareSessionConfig` for upstream's `resolveSessionToolSupport`
  and `paseoToolsDelivery`. The fork keeps `stripVoiceModeSystemPrompt` and the
  `VOICE_AVAILABLE_INSTRUCTION` append there; `voiceActive` and
  `withRuntimePaseoMcpServer` are gone from that method.
- The status pulse. Upstream deleted the 2130-line `sidebar-workspace-list.tsx` (#13459)
  and made sidebar sections pure projection data, so the project-header pulse is now a
  `statusEnteredAt` on the projection's icon mark, aggregated from the workspaces that put
  the project in its status. Row pulses still read the descriptor.
- The project pull-request browser hangs off the new group header's trailing actions,
  resolving its host the same way the `+` button does and appearing only where that host
  can hold worktrees. `useSidebarProjectStatus` is deleted: the projection computes the
  aggregate itself.
- `speak` keeps the fork's detach outcome ("Voice is not attached. Continue in the chat.")
  inside upstream's progress-notification timer.
- `voice-permission-policy.ts` was deleted by the merge without a conflict and is
  restored, with its test, rather than inlined.

**Dropped from upstream:** `session/voice/voice-mode-restore.test.ts`. It covers the
reload-based voice mode the fork replaced with attach/detach, and imports
`buildVoiceModeSystemPrompt`, which the fork removed.

**Also in this cycle:** upstream #14538 (an ACP session closed mid-turn now settles that
turn instead of leaving the manager waiting), dates on the six
`COMPAT(sideConversations)` shims, and the agent operating policy in `CLAUDE.md` now
names durable subscriptions, because 0.22.0 removed `notifyOnFinish`.

## 0.20.3 base decision — 2026-12-10

Merge upstream `v0.20.3` (`8fab1484`) into committed custom `1e7c6e84`, through
the gated v0.19.1 sync branch (`fm/paseo-merge-0191`, `e7dca856`). Merge base
`aabb11736`.

**Adopt upstream's keyboard shortcut engine and retire the fork's.** The fork's
`keyboard/actions.ts`, `keyboard-shortcuts.ts`, `route-shortcut.ts` and the
lucide test stub are gone. The fork's navigation history is re-expressed as
`paseo/navigation.back` and `paseo/navigation.forward` core actions, with
desktop `Cmd+[` / `Cmd+]` bound to them and web keeping `Alt+[` / `Alt+]`
workspace navigation.

**Reworked instead of carried:**

- ACP vendor turns and the plugin session detach path follow upstream close
  semantics: a failed close keeps the session routable for retry, and a
  detached session drops its runtime routing without closing the provider.
- `paseo.baseBranch` now feeds upstream's refs-snapshot resolver in
  `worktree-base-ref.ts`. A plain checkout still stores the exact ref in git
  config, and the resolver treats it as the default base.
- Usage provider accounts (the `providerId` discovery shape) moved into
  upstream's `discoverSource`, so the fork schema applies to host, agent and
  report discovery after upstream's refactor.

**Dropped carries:**

- `clearBinding` no longer closes children in parallel. Upstream's sequential
  loop keeps unclosed children in the map so a retry can finish them.
- `CLAUDE.md` no longer links `docs/queue-mirroring.md`; the doc was retired
  with the fork queue in 0.19.1.

**Includes the v0.19.1 sync branch.** Custom now contains PR #36
(`fm/paseo-merge-0191`, `e7dca856`), merged immediately before v0.20.3. That PR
is superseded by this merge; close it once custom is pushed.

## 0.19.1 base decision — 2026-12-05

Merge upstream `v0.19.1` (`a9a803be5`) into committed custom `4b2f0d4cd`; merge
base `1fea66215`.

**Adopt upstream's durable prompt queue and delete the fork's.** Upstream v0.19.1
ships the same behaviour end to end: sqlite-backed agent messages
(`packages/server/src/server/agent/agent-messages/`), held/state/seq delivery,
`agent.queue.sync`/`withdraw`/`promote` RPCs, `agent.queue.update`, receipts with
accept/complete, and `packages/app/src/composer/queue/` in the app. The fork
queue is retired, not ported: `packages/server/src/server/agent-queue/` (service,
store, send-or-queue, tests), `daemon-e2e/agent-queue-mirroring.e2e.test.ts`,
`packages/app/src/composer/queue-sync.ts` (+ test),
`packages/app/src/stores/queue-outbox-store/`,
`packages/app/src/contexts/session-queue-resume.test.tsx`,
`CLIENT_CAPS.durableAgentQueue`, the app's queue snapshot fields on the session
store, and `docs/queue-mirroring.md` with its links. The plugin `.queue` handle
(`withdraw`/`promote`/`sync`) is upstream's now; the fork-only enqueue/`retry`
variant is gone with the docs that described it.

Re-expressed on upstream so the fork's voice lane keeps working: spoken prompts
still always enqueue rather than interrupt, through
`AgentMessageDelivery.enqueue` with `activeTurnBehavior: "queue"` and
`wrapSpokenInput`, and `voice.input.receipts.read` answers from
`agentMessages.list()` filtered by the spoken-input attachment prefix, so a
receipt still names the client message that produced it.

**Adopt upstream tunnels (#11490) and delete the fork's service proxy.** The
fork's `service-proxy.ts`, its route store wiring, the `serviceProxy` daemon
config surface it served, and `docs/service-proxy.md` are gone; workspace
services project their tunnel through `packages/server/src/server/tunnels/`.
Remaining `serviceProxy` mentions are upstream's legacy config keys and the
`COMPAT(serviceProxyRemoved)` URL fields kept for older clients.

**Keep package.json script discovery on top of upstream's tunnel projection.**
Upstream rewrote `script-status-projection.ts` and `worktree-bootstrap.ts` around
tunnels, so the fork's discovery was re-applied there rather than carried as a
second projection: `list` parks `discoverPackageScripts` results on the runtime
store, the projection merges them under paseo.json entries and tags payloads
with `packageJson`, and `spawnWorkspaceScript` resolves a
`package.json:<path>:<name>` id to the package manager's run command in that
directory. The dispatch itself had been reverted to a raw `input` write, so no
OSC 633 exit code ever arrived and a finished script runtime stayed `running`;
`resolveWorkspaceScript` once more sends a `command` dispatch carrying
`completion: !isServiceScript(config)` and the executable, args and cwd.
`server_info.features.packageJsonScripts` is still advertised. In
the app the same gate keeps discovery lazy: the scripts menu and the header
scripts button pass `menuOpen` to `useWorkspaceScriptsMenuPages`, so
`listWorkspaceScripts` runs only while a menu is open.

**Restored after the merge silently dropped them.** A byte-identical-to-upstream
copy of a fork file loses its carries without any conflict to resolve. These
were re-applied: `replaceProviders`/`renameProviders`/
`appendSystemPromptExcludedProviders` in `daemon-config-store.ts` and the
daemon bootstrap; the voice receipt identity map in `websocket-server.ts`
(`principalId`/`clientId`/`attachmentId`/generation) plus
`features.checkoutBaseRefSet`; `setCheckoutBaseRef` on the client core, because
upstream reduced `daemon-client.ts` to a six-line re-export shim; the provider
icon carries in the model selector and provider selection; the sidebar row's
status pulse; `resolveInlinePathOpen` in `path-open.ts`; the Windows one-way
`killPtyProcess` guard alongside upstream's `forceKillPtyProcess` tree kill; and
provider-account `identify` in the claude, codex and copilot usage plugins.

**Kept: the per-message `skill` send option.** Upstream models skills as agent-profile
selection plus prompt metadata, and the app no longer sends one with a prompt (the
skill autocomplete inserts text). The client API still has to carry it, because the
pinned jcode v1 acceptance suite selects and clears a skill through
`sendMessage(agentId, text, { skill })` and asserts the appended reminder; without
the field those two scenarios fail. It stays a client option and a wire field
(`send_agent_message_request.skill`), forwarded as `runOptions.skill` so the
provider's `ProviderPrompt.skill` is populated; nothing in the app sets it.

**Restored after the second CI round dropped or forgot them.** ACP:
`sessionConfigSchema.wrap`; `runAcpProvider`'s `catalogRefresh`, workspace-only
`getCatalogCacheKey` skip and `launchWrap`; the `session.detach` capability and
input variant; the `session.pending_work` event schema. Usage: the daemon's
`features.usageReportsStreaming` flag and the client's `response.reports`
fallback, without which a client on this daemon validated no streamed reports
and listed none; that restoration also treated an absent `error` field as a
failure, so `listUsageReports` threw an empty `Error` at hosts that answer
without one. `server_info.features` also lost four fork-only advertisements,
so the app hid the features they gate: `forgeSearchChecks` (the project PR list
rendered no check pills), `companionStreamPortV1`, and
`providerConfigRename`/`providerConfigReplace`. `durableAgentQueueV1` is
deliberately not restored — upstream's durable queue replaced the fork's, so
advertising it would claim a lane that no longer exists. App tests:
`test-stubs/lucide-react-native.ts` carries upstream's icon list plus the fork's
five, because a stub missing `Laptop` failed every suite that renders a host
badge.

**Repaired the files the merge resolved to the fork's copy wholesale.** Fifteen
files kept their pre-merge fork content while upstream had rewritten them, so
v0.19.1's changes were simply absent, with no conflict to show for it. The worst
were `claude/agent.ts` (upstream's MCP-server delivery, single-flight query
launch, streaming block snapshots and subagent notification restoration all
missing) and `agent-manager.test.ts`, whose fork copy still imported the deleted
`InMemoryAgentTimelineStore`. Each is now a real three-way merge of upstream plus
the fork's carries.

- `claude/agent.ts` is upstream's file with the fork's `assertSessionOpen()`
  contract (a closed session throws at entry and after every await that can
  outlive it) and the macOS `USER`/`LOGNAME` fill-in that keeps Claude's Keychain
  account name stable under a LaunchAgent.
- `acp-agent.ts` merges upstream's machinery into the fork's admission state
  machine. `interrupt()` keeps the fork's contract — returning means the
  cancellation write settled — and starts upstream's hung-turn retirement
  unawaited; awaiting it inside `interrupt()` made every staged-replacement test
  time out and could retire the child before the terminal arrived. Upstream's
  process-group termination is what `ownsProcessGroup` reaches: the fork's
  dependency-injected terminator now signals the group it owns and still spares a
  detached `jcode serve` when `spareDetachedOnForce` is set.
- `worker-terminal-manager.ts` keeps both gates: upstream's silent drop for
  protocol-gated messages (`palette`) and the fork's explicit error when a
  `command` reaches a draining worker, which its test asserts.
- `voice-session.ts` keeps the fork's narrow host seam, so attaching voice mode
  never reloads or restarts the agent. Upstream's `requireVoiceSpeak` reload path
  and its two tests are dropped with it, since there is no reload left to check.
- Test files took upstream's list plus the fork's additions: the OMP fast-mode
  tests, the receipts test for a send that defers to the queue, the generic-ACP
  `reject-string-config` mode, upstream's v6/v7 worker draining test, and
  upstream's `worktree-bootstrap`/provider-rename harnesses. The fork's
  deferred-flush teardown test now asserts against a missing timeline instead of
  the deleted in-memory store.

`packages/protocol/src/messages.agent-queue.test.ts` was missing entirely: the
merge dropped upstream's added file, so the adopted queue protocol shipped
without the schema test that pins it.

**Adopted upstream where the fork's own tests encoded the older behaviour.**
Provider schemas are upstream's `.strip()` everywhere; the fork's `.strict()`
conversion is gone and upstream's evolvability test enforces that. Workspace-only
global discovery short-circuits with an empty catalog and zero spawns, so its
fork test is replaced by upstream's. A catalog or listing request reuses the
warm capability probe and the probe closes with the connection. A canceled turn
carries no error. Session listing follows every recorded cursor and slices to the
limit afterwards. The deferred-turn reply timer is reset by a completing tool
only when a `keepsTurnOpen` predicate exists.

**Fixed after the merge mixed two admission lanes.** Replacing an active prompt
is not a user stop, so it no longer bumps the stop generation that drops parked
prompts. `close()` closes the sessions before draining in-flight operations, so
an admission waiting on an active prompt is released instead of hanging the
close.

**Deleted: the fork's configured-provider usage inputs.**
`providerAccountUsageInputs` appended `provider.<id>` rows on top of a built-in
source's own discovery, which now reports each configured provider's login
itself; the append showed every provider account twice, so the helper and its
test are gone.

**Re-expressed: the jcode corpus elicitation case.** Paseo now advertises form
elicitation, so the recorded corpus's scripted accept cannot be what Paseo
answers. The replay harness plays the host instead: it answers each surfaced
`session.permission` question with a decline and the test asserts the agent got
`decline`, never the scripted accept.

**Followed upstream's wording where the fork's test text had drifted.** The file
viewer's copy action now reports `workspace.fileActions.pathCopiedLabel`
("Path"), the key the adopted catalog carries, so its e2e expectations read
"Copied Path". The artifact feed's offline state uses `defaultValue` instead of
`||`, which never fired because a missing key renders as the key.

**Repaired three e2e assumptions that only held on one machine state.** The
workspace header check now tolerates the project-name-to-branch-pair swap with
`expect(...).toPass()` instead of reading the subtitle once; the viewed-timeline
spec scopes its text assertions to `[data-message-text="true"]` so a matching
string in a tool payload cannot satisfy them; and the model-search spec seeded
its profile with `modelId`, a field the profile schema does not have, which made
the row modeless and left the model alone instead of applying `studio-fast`.
With the model named, that profile also matches the model-label query and ranks
above the results, so the arrow step steps down to the first model row instead
of assuming the two model matches are the only rows.

Carries kept through the merge: the ACP prompt lane with shared/vendor turns,
steering and detach; companion stream, artifacts, pins and Q&A; provider
accounts; voice receipts; native config; session metrics; the desktop
`build:version` wrapper and the app `pretypecheck` hook.

**Restored the fork behaviour the second pass of the merge dropped.** Passing
tests, not the file list, is what surfaced these: every one was a fork carry
that the merged code kept the shape of but lost the body of, or an upstream
rewrite the fork's own tests never exercised.

- `worktree-bootstrap.ts` lost the fork's launch guards. A script whose shell
  exits during bootstrap throws `Terminal stopped before script '…' could
  start` again instead of resolving, a plain script's command completion still
  records `working` → `idle` activity, the stopped entry keeps the `packageJson`
  identity that labels a discovered package script, and a draining worker's
  terminal (`supportsCommandDispatch === false`) is never reused for a new
  managed command.
- `websocket-server.ts` lost three things. `sendToConnection` returns whether a
  socket took the frame again, so voice output to a detached relay client fails
  loudly instead of silently; `terminalAttentionCopy` reports `Script finished`
  and `Script failed` with the script's name and exit code; and the
  `daemon_config_changed` handler repoints live agents on a provider rename and
  queues the storage migration, which `close()` drains.
- `provider-subagents/store.ts`: a reload used `deleteParent`, which deletes the
  parent's own timeline along with every child's. A rewound or resumed agent
  therefore lost the prompts a rewind targets (`TimelineRewindTargetError` on a
  restored session). Reload now calls `terminalizeChildren`, which marks the
  session's running children canceled and leaves all history in place.
- `agent-manager.ts`: `rewind` refuses a peer run before it resolves the target.
  A peer's turn owns the conversation, so an unknown message id must not answer
  you first (`PeerTurnActiveError`, not `TimelineRewindTargetError`).
- `terminal.ts` uses the shared cmd.exe dialect for `.cmd`/`.bat` shims
  (`windowsCommandLine` from `@getpaseo/plugin/internal/windows-command`) in
  both the spawn path and the fork's `buildTerminalCommand`, replacing the
  fork's local escaper that escaped every metacharacter twice. The fork's
  one-way Windows close stays, and the forced pass now reissues a close that
  threw: upstream's version force-kills the tree but never retries the console
  close, which leaks the ConPTY.

Three fork tests now assert upstream's behaviour instead of the fork's:
`getTimeline` is async, an agent message reaches the provider as
`<paseo-message …/>` after the prompt text, and a turn's start is dispatched to
subscribers rather than yielded on the caller's stream (so a late subscriber
replays it, and a replacement's start is observed there).

**Fixed what the ACP and process-tree carries broke in upstream's own tests.**
`interrupt()` keeps the fork's contract (returning means the cancellation write
settled) and starts upstream's hung-turn escalation unawaited, so upstream's
six retirement tests now observe the kill and the terminal instead of reading
them straight off `interrupt()`. Retirement itself had to change: the stop
ledger only accepts a terminal while the identity it captured is still live,
and retirement clears the connection before emitting, so `finishTurn` dropped
both the `turn_canceled` and the foreground slot. The retired turn is now
recorded (`retiredTurnId`) and the ledger accepts its terminal without an
identity, which is the same statement the retirement is making.

Two termination bugs came with the same merge. Probe cleanup inherited
`ACP_PROVIDER_TERMINATION`'s `spareDetachedOnForce`, so a stale import probe's
force signal spared the very processes it was meant to reap: sparing belongs to
a live agent's child, whose detached `jcode serve` other processes share, and a
probe is the daemon's own throwaway. `tree-kill` also restricted its first pass
to attached descendants, which is right for a graceful `SIGTERM` request and
wrong when the caller passes `SIGKILL` because a stop already timed out: the
launcher exits, the detached tail reparents, and no later walk can find it.

Upstream's `provider-account-discovery` test is deleted. It asserted the
`provider.<id>` rows the fork's `providerAccountUsageInputs` appended, and that
helper is gone: configured providers are discovered as their own scopes through
`providerEnvironments`, which `usage-sources/index.test.ts` already pins.

**Restored what the third CI round caught.** Two fork carries survived the merge
as declarations with nothing behind them, and both only failed far from the file
that looked wrong.

- `acp-agent.ts` kept upstream's `ACP agent process exited unexpectedly` log but
  placed it inside the foreground-turn branch. An idle child's death then logged
  nothing, and upstream's `acp-child-exit-recovery` e2e waits for that line
  before it sends the next message. The warning is back above the branch, with
  `idle` still in the payload.
- **The projection byte budget had no consumer.** Upstream's owned timeline
  replaced `agent-timeline-store.ts`, so `AgentTimelineFetchOptions.byteBudget`
  stayed declared and `session.ts` stayed a caller while nothing read it: a page
  was the 200-item default whatever it weighed, and upstream's routed 50 MiB
  timeline test saw the whole history in one page (`hasOlder` false). The budget
  lives in `timeline/internal/fetch-page.ts` now, the contract both the memory
  and sqlite backends share: it shrinks the projected limit until the selected
  page fits `largestFittingProjectedLimit`, which is also what keeps a page under
  a relay client's cap. An absent budget keeps upstream's item paging untouched.

**Restored three carry details the built-in plugin tests caught** once the
earlier failing step stopped hiding that suite.

- `resolveClaudeCredentials` lost its routeless branch, so the default login
  crashed on `route.store` instead of reading the Keychain and then
  `CLAUDE_CONFIG_DIR`/`~/.claude`. A configured provider account still reads only
  its own directory.
- Copilot's `fetchUsage` kept upstream's hard throw when there is no token. A
  configured provider account stays visible without a credential, so it reports
  `no_quota` with a reason instead; the throw is left for the host's own login.
- A malformed vendor error on a failed peer turn now gets upstream's generic
  `ACP turn failed` reason rather than an end event with no error at all.

## 0.17.4 base decision — 2026-11-25

Merge upstream `v0.17.4` (`2b3559b10`: upstream main `1fea66215` plus four
release commits) into committed custom `45ae7fcb9`. Upstream main
`b6375b142` was 26 commits ahead when the base was chosen and was not adopted:
the cycle adopts release tags. The release branch does not contain
`v0.17.0-beta.1`, so resolve against beta.1 rather than Git's 0.16.2 merge base.

Keep the fork's ACP prompt lane, shared/vendor turns, steering and detach, and
graft upstream #10310's deferred turns onto them: a turn deferred on running
background tools takes steers into its follow-up reply; a new prompt completes
a deferred turn whose wire prompt already returned; Stop retires it; and the
deferred settle releases the ordered prompt response before waiting. Every local
terminal, including upstream's deferred ones, goes through the fork's
deduplicating `endLocalTurn`. The wire router keeps the fork's update slots and
prompt-response ordering and adds upstream's wire sequence observer. Adopt
upstream's per-command transformer hook, giving it the connection policy, and
classify jcode skills per command. Session listing keeps upstream's scan cap and
the fork's repeated-cursor guard.

Adopt #10483's agent `queue`/`steer`/`interrupt` semantics and its old-client
mapping. Keep the fork's skill and expected-turn guards before a plugin steer is
inserted. Port provider accounts onto #9661's provider pages: Add account on a
builtin provider's page, Edit account on an account's page, grouped list rows
with the base provider's icon. The fork's Android table and text selection
change now lives in the vendored `packages/react-native-enriched-markdown`
(#10499), which replaces the patch file. Carry session metrics through the
fork's record initialisation. Regenerate the lockfile and Nix dependency hash.

## 0.17.0-beta.1 base decision — 2026-11-20

Merge upstream `v0.17.0-beta.1` (`6c89950b2ef77efee47b127d09d05eb347d25f33`)
into committed custom, including the previously published custom head.

Replace the fork's queue reservation errors and pre-send receipt cleanup with
upstream #9757/#9580's `ForegroundPromptStart`, `idleOnly`, `admit` and
`beforeDispatch`. Keep durable voice attachment and logical speech identities;
the queued receipt callback runs after foreground reservation and acceptance
waits for that prompt's start promise. Publish companion outcomes in the
terminal snapshot after run settlement, so queue listeners never observe idle
with a still-tracked run. A failure after the receipt boundary
holds the item as uncertain until the user retries or discards it. Drop the
old replacement-path tracing now that upstream owns the foreground lane.

Rework shared/vendor ACP turn ownership, skill selection, steering, replay and
detach onto #10193's permission cancellation and native unattended modes.
Keep the fork's local auto-accept setting for agents without an unattended
mode, sharing the new permission path and refusing policy bypass. Capture
Stop's generation before upstream's mutation lane so Stop cancels every
already-admitted prompt, including one waiting for another admission.

Keep upstream #9927's Claude Bypass ask-source policy and ANSI-stripped
permission descriptions; replace the older overlapping permission test with
upstream's. Keep the fork's live-mode rollback and version probes alongside
upstream's independent Ultracode control and live effort updates. Retire the
fork test assumption that every effort change restarts a query; exercise
rollback with the launch-time Ultracode change instead. Adopt the extracted native audio
engine, retaining the fork's static module import and playback regression tests.

Keep #9823/#9836's complete Pi/OMP model names, #10126's OMP approval mapping,
#10187's OpenCode service-death settlement, #9781's plugin instruction wiring,
#10049's plugin state hooks and #10153's provider-close reopening. Retain fork
side conversations, attachment authority, restored native config and detach.

Adapt fork-local PR lookup to upstream's shared poll reader and default-branch
filter; check the fork before its parent. Combine workspace PR defaults with
upstream existing-worktree selection, preserve companion capability and
attention rows, and adapt artifact previews to the new loading/ready/failed
URL result. Use upstream's sidebar row style and keep the PR shortcut.
Regenerate the merged lockfile and Nix dependency hash.

The manifest's `upgrade/basket-0.15.2` is already an ancestor of custom;
retain its entry and all other carries. The initial conflict-only stop was
withdrawn; source and assembled-build gates must pass before publication.

## 0.16.0-beta.2 base decision — 2026-11-12

Advance custom to upstream `v0.16.0-beta.2`
(source commit `23bae61535542a45ade7196a7b3c152705f16de3`), retaining merged PR27's
lean checkout-placement lookup. Keep the existing TMAD-derived carry for
this release; its removal is a separate task after fleet activation.

The beta and stable branches diverged before 0.15.3. Where custom was
byte-identical to that stable tag, use the beta's updated owner, including
responsive control sizing. Preserve fork-specific changes at the shared
provider, side-conversation, plugin and protocol seams.

ACP disconnect failure and abandoned-approval cleanup now share the fork's
stop/successor admission path. The reservation rechecks transport death
after queued admission, and terminal delivery leaves slot ownership to the
identity-checked settlement path. Merge the enriched-markdown patches on
their applied package sources, retaining Android table selection and copy
alongside the beta's web inline-image fixes. Regenerate dependency metadata
and the Nix hash from the merged manifests.

## 0.15.2 build and deploy — 2026-11-06

Built `0.15.2-fork.261106-2234.gae9279071e78` from
`ae9279071e783898b5180a917805e8aa3c325e60` and published it: all seven
packages resolve from npm and `mine` pushed cleanly through
`fork-npm-publish.yml`. The basket carry needed one adaptation commit
(`upgrade/basket-0.15.2`): 0.15.2 removed `buttonControlHeight`,
`FieldControlSize` and the `xs` control size, and the merge applied the
carried UI hunks cleanly beside custom's new-API code, so only typecheck
saw it.

Deployed to pluto (canary), ceres, makemake and triton, each verified on
the stamp with real Claude and Codex turns on pluto. Pluto needed a manual
step: its unit is a read-only nix-store symlink and the fork pin lives in
`/etc/systemd/system.control/paseo-daemon.service.d/90-fork-release.conf`,
which `setup-paseo.sh` does not rewrite, so the first run restarted the
old 0.14.0 pin and reported success.

Saturn failed. Its one-shot deploy installed the arm64 bundle and reached
`canonical-daemon-start`, but the launchd-started daemon stalled after
`Workspace registries bootstrapped` with the main thread blocked in
`open()`; it never listened, and the starter gave up with `not ready`
after 600s. Reproduced on a second kickstart. The same bundle started from
an ssh shell (`daemon start`, identical argv) served health 200 in
seconds, and a copy of the state dir without `models`/`runtime`/
`opencode-worktrees` also started under ssh, so the trigger is the launchd
job context and not the state or the bundle alone. The preserved 0.14.0
bundle in the same job started in 10s, so saturn was rolled back to
`0.14.0-fork.261030-0840.g64487f6805ee` and left healthy on it. Neptune was
not deployed: the cycle stopped at the failed host.

## 0.15.2 base decision — 2026-11-06

Advance `custom` from `v0.15.1` to upstream stable `v0.15.2` (`e896c05b0`),
a direct descendant of the previous base. 190 files, no conflicts. The
release is the first-run setup flow (#8363, #8824): `packages/app/src/onboarding/`
and `packages/app/src/project-suggestions/` are new, first launch goes from the
loading screen into setup, the theme picker becomes a tile grid, and controls
collapse to two sizes.

It touches six files the fork also edits, and every one auto-merged: the nine
i18n resource files (fork strings beside upstream's new setup keys),
`protocol/src/messages.ts` with `authorization/operation-permissions.ts` (both
exhaustive over message types, so a missed fork entry fails closed),
`server/src/server/session.ts`, `websocket-server.ts`,
`client/src/daemon-client.ts` and the theme-driven
`screens/workspace/workspace-desktop-tabs-row.tsx`. Typecheck is the gate that
catches that class; lint does not.

`npm ci`, `build:server`, typecheck, lint and the seven authorization tests
pass on neptune, plus the node suites for the seam features: app 232 (side
conversations, subagents track, workspace tabs, panel manifest, i18n
resources, native release version), server 348 (session, side conversations,
provider registry wrap, plugin compiler and process), protocol 23, client 256.
Android device validation remains outstanding.

## 0.15.1 base decision — 2026-11-05

Advance `custom` from `v0.15.0-beta.1` to upstream stable `v0.15.1`
(`c4dc36272`), a direct descendant of the previous base. Nine commits, no
conflicts. Interrupted-agent recovery becomes opt-in (#8619): `bootstrap.ts`
and `config.ts` flip the `resumeOnStartup` default beside the fork's
system-prompt policy fields, and no fork code relies on the old default.
Native chats keep reconnect and update status visible (#8568), and the daemon
starts when the terminal worker cannot (#8810).

`npm ci`, `build:server`, typecheck, lint and the seven authorization tests
pass on atlas.

## 0.15.0-beta.1 base decision — 2026-11-03

Advance `custom` from `v0.14.0` to upstream `v0.15.0-beta.1` (`8bd38fb23`),
the newest published release including betas; `v0.15.0-beta.1` continues from
mainline, which diverged from the `v0.14.0` release branch at `8419c2122`, so
both sides carried version-field changes. Thirty-one conflicts: version
fields, the lockfile and the store-screenshot staging take upstream; the fork
keeps side-conversation rows, sheet targets, event-selector gating, the
`pkg.version` app version source and the system-prompt policy picker.
Upstream's terminal-keep capability, agent-resume settings and the
`./internal/lifecycle` plugin export land beside the fork's seams. The fork's
enriched-markdown patch is already a content superset of upstream's — the
file-level conflict was textual only, and the fork's patch applies to the
pristine package unchanged.

## 0.14.0 base decision — 2026-10-30

Advance `custom` from `v0.13.2` to upstream stable `v0.14.0`.
Preserve version overrides, side conversations, closed-session fences and
provider policy exclusions. Move the plugin SDK alias checks into upstream's
worker-side compiler and side-conversation targets into the new in-place
subagent target helper, retaining compact side-conversation tabs. Guard idle
runtime cleanup while a side question is pending. Regenerate the enriched-markdown patch from merged
dependency sources, retaining Android selection and table copy.

## 0.13.2 base decision — 2026-10-27

Advance `custom` to upstream stable `v0.13.2` (`d2941157a`). Regenerate the
enriched-markdown patch from a source merge: retain Android cell selection,
short link taps and whole-table copy alongside upstream's settled-row
measurement and lifecycle fixes. The other upstream changes merge cleanly.

Patch application, `build:server`, typecheck, lint and the seven authorization
tests pass. Android device/instrumentation validation remains outstanding.
The [difference audit](https://github.com/camerontaylor/agents/blob/cd412623d27b7f46ad2d7be5aa3fe782c0938947/docs/paseo-fork/archive/fork/audit-0.13.2.md) assesses permanent work and the live
external basket, including upstream replacements and plugin extraction options.
The concurrent unified artifact-version change is retained; its 27 release-tool
and eight native-version tests pass on this base. Neptune's Desvio base pin and
manifest header now name 0.13.2, with backups beside both files. No carries are
removed and no plugins are migrated. Rebuild and gate the basket before
publishing or deploying.

## 0.13.0 base decision — 2026-10-25

Advance `custom` from `v0.12.0` to upstream stable `v0.13.0` (`d34d17a90`).
Thirteen conflicts, all import or union shaped: keep the fork's plugin SDK
alias mapping and side-conversation rows, adopt upstream's plural
`projectAgentMessages`, `SubagentRow.address` and `pickRelayPatch`, and keep
upstream's `pluginReactNativeEntrypoint` compat entry annotated in the derived
SDK specifier list. Upstream removed the WebView terminal renderer; the fork's
terminal selection tests merge without a textual conflict, so re-run the native
selection suite rather than trusting the merge. The Desvio base moves with this
decision; rebuild the basket before publishing or deploying.

## 0.12.0 base decision — 2026-10-20

Advance the preserved beta.3 custom merge to upstream stable `v0.12.0`
(`cafe4b01c`). Keep the five beta.3 conflict decisions and union upstream
subagent selector imports with the fork's side-conversation selector tests.
Retain the beta.3 postmortem below. Rebuild and gate the accepted basket on
this stable base before publishing or deploying. Real OMP on Triton remains
unverified because its selected provider has no credentials; preserve the failed
receipt and verify authenticated providers during host canaries.

The stable basket retains the accepted beta.1 owner deltas. Retire duplicate
#7179 and #7169 production carries in favor of stable upstream implementations;
keep fork closed-session/mode-error guards, sourced message identity, symmetric
OMP command/ACK tests and cleanup failure reporting. Keep #6762, #7057, #7062,
#7146 and #7106 because they remain unmerged. Preserve workspace-relative file
opening and account cache invalidation through stable's replacement owners.

## 0.12.0-beta.3 base decision — 2026-10-19

Advance from the reviewed beta.1 custom merge to upstream `v0.12.0-beta.3`.
Skip beta.2 and stable 0.11.4. Keep side conversations, closed-session fences,
ACP cancellation ownership and Pi effort/cache-risk behavior. Preserve upstream
active-query reuse and additive Usage snapshots. Rebuild the accepted beta.1
basket separately, retiring carries only after proving upstream equivalence.
Publication and host deployment remain gated by the fleet release cycle.

## 0.13.0 same-base rebuild: tree-kill carry — 2026-10-25

No new upstream tag: `v0.13.0` was already merged into `custom`. Rebuild
`mine` on the same base to ship the new basket carry
`fix/tree-kill-spare-detached` (upstream #7843, 402d083f5e). Paseo tree-killed
a shared `jcode serve` whenever one ACP adapter (including the short-lived
history-resume adapter) closed, failing every other jcode agent with
`Jcode daemon disconnected` / `Broken pipe (os error 32)`. The carry makes
tree-kill spare `setsid` descendants. This cycle syncs with `origin/custom`
(which carries the `fork/repros/tree-kill-detached` harness) and gates a new
`0.13.0-mine.<stamp>`; the pluto canary also runs that harness.

## 0.11.2 base decision — 2026-10-11

Advance `custom` and the Desvio base to upstream `v0.11.2`, the newest
published release including betas. Preserve the six ordered carries and
keep the ACP model-switch and CLI default-thinking fix as a separate carry.
Rebuild and validate the complete basket before packaging; this cycle stops
before publication and deployment.

## 0.11.1 base decision — 2026-10-08

Advance `custom` to upstream `v0.11.1`. Preserve cancellation ownership,
side conversations and canonical host SDK identity. Repair Usage negotiation
for mixed versions. Move ZCode to the pinned native provider plugin and put
its daemon policy in global and project `AGENTS.md`; keep the system-policy
path for other providers.

Retire observer fanout #3117 and thinking display #4355. Keep only command
argument hints from #3369. Port the remaining six PR carries and fourteen
infi features onto the new base. The validated external basket stays separate
from `custom`; no deployment or publication is implied by this source sync.

## 0.11.0-beta.3 base decision — 2026-10-02

Advance `custom` and the Desvio base to upstream `v0.11.0-beta.3`. The two
intervening betas fix packaged plugin startup and usage source discovery and
authentication. Rebuild the ordered carries, including every infi-pc intake
branch, before deploying the fleet.

## 0.11.0-beta.1 base decision — 2026-10-01

Advance `custom` and the Desvio base to upstream `v0.11.0-beta.1`. Preserve
the ACP cancellation boundary while adopting upstream provider options. Rebuild
the ordered external carries before deploying the fleet.

## 0.10.2 base decision — 2026-10-01

Advance `custom` and the Desvio base to upstream `v0.10.2`. This release fixes
OpenCode v2 long-running turns, edit details, question cards, and context usage.
Rebuild the full basket so the infi-pc intake ports remain above `custom`.

## 0.10.1 base decision — 2026-09-29

Advance `custom` to upstream `v0.10.1`, the latest published release including
betas. Pin the local Desvio build base to that tag; it includes #5227's
external-volume protection. Preserve the fork's side conversations and ACP
cancellation boundary alongside upstream's injectable Claude rewind SDK.

## npm channel goes automatic — 2026-09-13

Scope confirmed as **`@camerontaylor`** (the ADR's "personal scope, pending
approval"). `.github/workflows/fork-npm-publish.yml` publishes every push to
`mine` through npm trusted publishing (OIDC, GitHub-hosted runner, provenance
attached) — no long-lived token, which npm is retiring for CI anyway. The
first version of each of the 7 packages still has to go out with a token
(npm cannot attach a trusted publisher to a package that does not exist,
npm/cli#8544); the workflow carries a one-run `BOOTSTRAP_NPM_TOKEN` path for
that. `release-fork.mjs` gained `--fork-number auto` (next N from the
registry), `--no-github-release`, pushes only the tag (never the branch), and
stamps `<base>-fork.N` when the base is a stable release: `0.8.0.fork.1` is
not semver and npm rejected it at pack time. First automatic version:
`0.8.0-fork.1`.

## 0.7.0-beta.2 base decision — 2026-08-30

Fork base advanced to upstream `v0.7.0-beta.2` (4e60c2880b4c9ebdb9937be4782a21406bab9933,
CI green at tag time): the fork daemon must not be older than the stock
0.7.0-beta.2 client it replaces
(`fork/plans/ralplan-fork-release-channel.md`, Sitting 1 step 1). Branch
`plan/fork-release-channel` rebased onto the tag ahead of the first fork release
(0.7.0-beta.2.fork.1).
