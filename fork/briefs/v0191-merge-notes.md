# v0.19.1 merge working notes (branch fm/paseo-merge-0191)

Base: origin/custom `4b2f0d4cd`. Upstream tag: `v0.19.1` (`a9a803be5`).
Merge is open in the worktree; nothing committed.

## Carry policy used so far

1. Upstream wins where upstream now implements the same behavior.
2. Fork behavior survives where upstream lacks it.
3. Both-added hunks are joined; every dropped fork behavior must be listed under
   "Retirements" below and in `fork/CHANGELOG.md`.

## Blocking decision: durable queue

The fork carries its own durable prompt queue (`packages/server/src/server/agent-queue/`,
~4.2k lines with tests, plus `docs/queue-mirroring.md`, session wiring, app composer queue
paths, and voice queueing through it).

Upstream v0.19.1 ships its own durable queue end to end:
`packages/server/src/server/agent/agent-messages/` (sqlite store, held/state/seq,
`enqueue`/`withdraw`/`promote`/`flush`), `AgentQueueBackend` in `session/agent-queue-source.ts`
synced as a collection, `agent.queue.*` RPCs, receipts with `accept`/`complete`, plus
`packages/app/src/composer/queue/`.

Keeping both means porting the fork queue onto the rewritten turn pipeline and keeping two
queue implementations in the timeline. Adopting upstream means deleting the fork queue and
re-expressing only what upstream lacks:

- voice prompts always enqueue (idle or busy) instead of interrupting, with `wrapSpokenInput`
- receipt identity for spoken input (`sendSpokenInput(agentId, text, messageId)`)
- `MessageReceipts.listForAttachment` (app attachment receipts)

Recommendation: adopt upstream, retire the fork queue and `docs/queue-mirroring.md`.

## Second decision: skill run option

Fork forwards `SendMessageOptions.skill` into `AgentRunOptions.skill`. Upstream v0.19.1 models
skills as `AgentSkillSelection` prompt metadata (`kind: "command" | "skill"`), so the fork
carry is redundant unless the app still sends the old option.

## Resolved so far

- package manifests (upstream + fork wrappers: `build:desktop`, app `pretypecheck`)
- `CHANGELOG.md`, `CHANGELOG.zh-CN.md`, `.oxfmtrc.json`, `docs/glossary.md`,
  `docs/terminal-activity.md`, deletion of `docs/service-proxy.md`
- i18n `packages/app/src/i18n/resources/*.ts` (9 locales)
- `packages/protocol/src/messages.ts` (fork side-conversation + renameProviders + upstream
  sync/withdraw/promote queue), `operation-permissions.ts`, wire-compat tests
- `packages/server/src/server/message-receipts/index.ts` (fork implementation + upstream
  accept/complete)
- client carries ported onto upstream `daemon-client-core.ts`: `VoiceTransport`, skill option,
  `filterSupportedEventSelectors`, `detachProviderSession`, `updateCompanionEntry`,
  `scanAgentArtifacts`
- `packages/plugin/src/server/acp-internal/connection.ts`
- `packages/server/src/server/agent/agent-manager.ts`: all 32 hunks (resume/register/reload/
  closure/cancel/record paths) resolved keeping fork artifacts/companion/native-config carries

## Resolution ledger (WIP commit)

All 80 conflicts are resolved in the working tree, so the tree can be committed and pushed as a
WIP snapshot. Files are recorded by the side that won; anything under "took ours" keeps the fork
behavior and still needs upstream's v0.19.1 additions ported, and anything under "took theirs"
drops a fork carry that has to be re-applied.

- Took ours (fork keeps the file; upstream additions not yet ported): `panels/agent-panel.tsx`
  (fork chat dock, artifacts pane, companion stream; upstream's initial-history overlay
  wiring dropped), `agent-stream/view.tsx`, `assistant-file-links/path-open.ts`,
  `plugins/evaluate.ts`, `provider-selection/provider-selection.ts`, `stores/session-store.ts`
  (+ test), `test-stubs/lucide-react-native.ts`, `components/sidebar/sidebar-workspace-row-content.tsx`
  (upstream's `leadingVisual` restructure dropped), `voice/voice-runtime.ts` (upstream's
  mic-release-on-failure `inner finally` dropped), `screens/workspace/scripts/*` (upstream's
  tunnel menu pages dropped), `server/agent/agent-manager.test.ts`,
  `server/agent/providers/acp-agent.test.ts`, `server/agent/providers/omp/agent.test.ts`,
  `server/daemon-e2e/omp.real.e2e.test.ts`, `server/message-receipts/index.test.ts`,
  `server/session.test.ts`, `terminal/worker-terminal-manager.ts` (+ test),
  `utils/tree-kill.ts` (upstream's `ownsProcessGroup`/exit-waiter rework dropped),
  `agent/providers/claude/agent.ts`, `agent/providers/acp-agent.ts` (fork ACP admission and
  stop boundary machine kept whole), `message-receipts` fork implementation,
  `session/voice/voice-session.ts` (+ test), `terminal/terminal.ts`,
  `plugin/src/server/acp.ts`, `provider.ts`, `acp.test.ts`,
  `session/workspace-scripts/workspace-scripts-service.ts` (+ test).
- Took theirs (upstream keeps the file; fork carry dropped for now):
  `components/combined-model-selector.tsx`, `contexts/session-context.tsx`,
  `assistant-selection-copy/content.browser.test.ts` (fork non-Latin wide-character test lost),
  `server/bootstrap.ts`, `server/daemon-config-store.ts`, `server/plugins/index.ts`,
  `server/plugins/usage-sources/index.ts`, `server/websocket-server.ts`,
  `server/workspace-git-service.ts` (+ primitive test), `server/worktree-bootstrap.ts`,
  `server/script-status-projection.ts`, `server/plugins/compiler-build.ts`,
  `server/agent/agent-prompt.ts` (+ test), `server/agent/providers/pi/agent.ts`,
  `plugins/*-usage-source/server/usage.ts` (3), `cli/tests/46-...`.
- Merged by hand: packages manifests, `CHANGELOG*`, `.oxfmtrc.json`, `docs/glossary.md`,
  `docs/terminal-activity.md`, i18n resources, `protocol/messages.ts`,
  `operation-permissions.ts`, client `daemon-client-core.ts`, plugin
  `acp-internal/connection.ts`, `agent-manager.ts`, `session.ts`,
  `components/ui/segmented-control.tsx` (both `textWrap` and `fill`/`wrap`),
  `compact-workspace-header/tab-switcher.tsx`, `app/_layout.tsx`,
  `assistant-file-links/parse.test.ts`, `subagents/archive-finished.ts`,
  `e2e/support/helpers/seed-client.ts`, `utils/checkout-git.ts` (both
  `getCheckoutPlacement` and `getCheckoutIdentity`), `server/persistence-hooks.ts`,
  `workspace-script-runtime-store.ts`, `agent-loading.ts`, `agent-run-state.ts`,
  `provider-snapshot-manager.ts`, `opencode/test-utils/v2-harness.ts`,
  `generic-acp-agent.request-errors.test.ts`, `websocket-server.terminal-notifications.test.ts`,
  `test-utils/session-stubs.ts`, `plugins/compiler.test.ts`, `email` link long-press Kotlin.
- Deleted: `server/agent/agent-timeline-store.ts` (upstream removed the store; the types module
  stays).
- Queue-gated files (pending the captain's decision): `composer/index.tsx`,
  `composer/actions.ts` (+ test), `composer/agent-controls/model-sheet.tsx`,
  `server/session.ts` voice entry point (speech now enqueues through upstream's
  `handleSendAgentMessage`), and `packages/server/src/server/agent-queue/` (still present,
  uncompiled against the new protocol).

## Build and typecheck signal (after the WIP commit)

- `npm run build:client` (protocol, relay, client) and `npm run build -w @getpaseo/plugin` both
  pass on the merged tree. Reaching that took three fixes: remove the dangling fork queue aliases
  from `protocol/src/messages.ts`, delete the orphaned `client/src/agent-queue-handle.ts` (both
  marked QUEUE-PENDING and restorable from `4b2f0d4cd`), and restore upstream's plugin SDK surface
  into the fork's `server/provider.ts` (`catalogRefresh`, `launchWrap`, `ProviderClientInfo`,
  `request.cancel`, `parseProviderInput`, `parseProviderEvent`, `session.launch_wrap`) plus
  `includeToolCall`/`turnEnd`/`interruptGraceMs`/`interruptKillGraceMs` in `server/acp.ts`.
- `npm run typecheck -w @getpaseo/server` is down from 171 to 106 errors after those builds.
  `session.ts` holds 63 of them, split between the queue retirement (`AgentQueueService`,
  `AgentQueueSnapshot`, `agentQueueService` on `SessionOptions`) and the voice host mismatch
  (`handleSendAgentMessage`, `reloadAgentSession` resolving against the fork's older `Session`).
  `agent-manager.ts` is now clean. The rest: `bootstrap.ts` 6 (two missing
  `@modelcontextprotocol/*` modules plus the scripts health-check callback shape),
  `preprocess-image.ts` 5 and `exif-orientation.ts` 2 (missing `@silvia-odwyer/photon-node`,
  i.e. the worktree's shared `node_modules` predates the merged lockfile), `websocket-server.ts`
  6 (fork voice broker against upstream wiring), `workspace-scripts-service.ts` 3 (fork's
  scripts service kept while upstream callers expect `openTunnel`/`service-proxy`), and a tail
  of 1-2 line misses.

The queue-independent work left is small and named: reconcile `websocket-server.ts` with the
fork voice broker, reconcile `workspace-scripts-service.ts` with upstream's tunnel model, and
run a full `npm ci` in this worktree so the missilg modules resolve.
- The earlier 1332-error count was measured against stale workspace declarations and should be
  ignored.

## Next steps after the queue decision

1. Reconcile the ledger: port the upstream additions listed under "took ours", and re-apply the
   fork carries listed under "took theirs" that survive the queue decision.
2. Typecheck package by package, server first, then app, cli, desktop, plugin.
3. Regenerate `package-lock.json` and `nix/npm-deps.hash` after `init-worktree` settles.
4. Run the named suites for the carries that moved (receipts, session, agent-manager, plugin ACP).
5. Write the `fork/CHANGELOG.md` entry with the retirements.

## Open verifications

- `agent-manager.ts` needs a compile: `durableTimelineHasRows` is now unused in
  `initialRecordFields`, and `AgentRunBusyError` extends `AgentTurnBusyError`.
- `packages/plugin/src/server/acp-internal/connection.ts` was resolved without markers but has
  not been typechecked (possible duplicate `includesToolCall`).
- Dependencies not refreshed (`node fork/scripts/init-worktree.mjs`).
- `fork/CHANGELOG.md` entry not written.
