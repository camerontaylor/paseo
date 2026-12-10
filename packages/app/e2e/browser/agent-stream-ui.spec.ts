import { test, expect } from "../support/fixtures";
import type { Page } from "@playwright/test";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import {
  awaitAssistantMessage,
  expectAgentIdle,
  expectInlineWorkingIndicator,
  expectRunningAgentChrome,
  expectTurnCopyButton,
  expectScrollFollowsNewContent,
} from "../support/helpers/agent-stream";
import {
  expectScrollStaysFixed,
  clickToolCallBesideScrollToBottomButton,
  readScrollMetrics,
  scrollAgentChatToBottom,
  scrollChatAwayFromBottom,
  waitForScrollableChat,
} from "../support/helpers/agent-bottom-anchor";
import { delayCreatedAgentInitialTailResponse } from "../support/helpers/agent-timeline-gate";
import { selectModel } from "../support/helpers/app";
import { clickNewChat } from "../support/helpers/launcher";
import { closeSheet } from "../support/helpers/sheet";
import {
  expectComposerVisible,
  expectComposerDraft,
  fillComposerDraft,
  startRunningMockAgent,
} from "../support/helpers/composer";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  seedRunningMockAgentWorkspace,
} from "../support/helpers/mock-agent";

const SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE = 360;

async function openCompactAgentMenu(page: Page) {
  await page.getByTestId("workspace-tab-switcher-trigger").click();
  await page
    .locator('[data-testid^="workspace-tab-menu-"][data-testid$="-trigger"]')
    .filter({ visible: true })
    .first()
    .click();
}

async function openArtifactView(page: Page, width: number) {
  await expect(page.getByTestId("agent-view-switcher")).toBeVisible();
  if (width === 390) {
    await openCompactAgentMenu(page);
    await expect(page.getByText("Find in chat", { exact: true })).toBeVisible();
    await page.getByText("View artifacts", { exact: true }).click();
    await page
      .getByRole("button", { name: "Bottom sheet backdrop", exact: true })
      .first()
      .click({ position: { x: 10, y: 10 } });
    await expect(page.getByTestId("workspace-tab-switcher-new-agent")).not.toBeVisible();
  } else {
    await page.getByTestId("agent-view-artifacts").click();
  }
}

function featureRequestCounts(counts: Record<string, number>) {
  return Object.fromEntries(
    Object.entries(counts).filter(
      ([type]) => type.startsWith("agent.artifacts.") || type.startsWith("agent.companion."),
    ),
  );
}

async function openArtifactAndReturn(page: Page, width: number, draft: string) {
  await page.getByTestId("artifact-card-u2d-report.html").click();
  await expect(page.getByTestId("file-html-preview")).toBeVisible();
  await expect(
    page.frameLocator('[data-testid="file-html-preview"]').getByRole("heading", {
      name: "Collected file evidence",
      exact: true,
    }),
  ).toBeVisible();
  if (width === 390) {
    await closeSheet(page, "u2d-report.html");
    await expect(page.getByTestId("file-html-preview")).toHaveCount(0);
  }
  await expectComposerVisible(page);
  await expectComposerDraft(page, draft);
}

for (const width of [1280, 390]) {
  test(`U2d populated artifacts use the canonical entry without artifact RPC at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 960 });
    const wire = await installDaemonWebSocketGate(page);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: `u2d-artifacts-${width}-`,
      title: "U2d collected artifacts",
      repo: {
        files: [
          {
            path: "u2d-report.html",
            content: "<!doctype html><title>U2d report</title><h1>Collected file evidence</h1>",
          },
        ],
      },
    });
    try {
      const collection = await agent.client.scanAgentArtifacts(agent.agentId);
      expect(collection.addedOrUpdated).toBeGreaterThan(0);
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      const draft = `Preserved artifact draft ${width}`;
      await fillComposerDraft(page, draft);
      const before = wire.getClientRequestCounts();
      await openArtifactView(page, width);
      const filter = page.getByTestId("companion-stream-pending");
      await expect(filter).toHaveText("Show All");
      await filter.click();
      await expect(filter).toHaveText("Show Open Only");
      await expect(page.getByTestId("artifact-card-u2d-report.html")).toBeVisible();
      await expect(page.getByTestId("artifact-card-u2d-report.html")).toContainText(
        "u2d-report.html",
      );
      await page.screenshot({ path: testInfo.outputPath("populated-artifacts.png") });
      await page.getByTestId("agent-view-chat").click();
      await expectComposerDraft(page, draft);
      await page.getByTestId("agent-view-artifacts").click();
      await expect(filter).toHaveText("Show All");
      await filter.click();
      await expect(filter).toHaveText("Show Open Only");
      await expect(page.getByTestId("artifact-card-u2d-report.html")).toBeVisible();
      await openArtifactAndReturn(page, width, draft);
      const after = wire.getClientRequestCounts();
      const artifactRequests = featureRequestCounts(after);
      expect(featureRequestCounts(before)).toEqual({});
      expect(artifactRequests).toEqual({});
      expect(wire.getClientRequestCount("session.events.set_subscription.request")).toBeGreaterThan(
        0,
      );
      await testInfo.attach("collected-artifacts-and-opening-wire", {
        body: JSON.stringify({ collection, before, after, artifactRequests }, null, 2),
        contentType: "application/json",
      });
    } finally {
      await agent.cleanup();
    }
  });

  test(`U2d absent companion capability retains supplied files without feature RPC at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 960 });
    const wire = await installDaemonWebSocketGate(page);
    wire.setServerFeaturesStripped(["companionStreamPortV1"]);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: `u2d-artifacts-absent-${width}-`,
      title: "U2d absent artifacts",
      repo: {
        files: [
          {
            path: "u2d-report.html",
            content: "<!doctype html><title>U2d report</title><h1>Collected file evidence</h1>",
          },
        ],
      },
    });
    try {
      const collection = await agent.client.scanAgentArtifacts(agent.agentId);
      expect(collection.addedOrUpdated).toBeGreaterThan(0);
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      const draft = `Preserved old-host draft ${width}`;
      await fillComposerDraft(page, draft);
      const serverInfo = wire.getDeliveredServerMessages("status");
      expect(serverInfo).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            payload: expect.objectContaining({
              status: "server_info",
              features: expect.not.objectContaining({ companionStreamPortV1: expect.anything() }),
            }),
          }),
        ]),
      );
      const snapshots = wire.getDeliveredServerMessages("fetch_agent_timeline_response");
      expect(snapshots).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            payload: expect.objectContaining({
              agent: expect.objectContaining({
                id: agent.agentId,
                artifacts: expect.arrayContaining([
                  expect.objectContaining({ path: "u2d-report.html" }),
                ]),
              }),
            }),
          }),
        ]),
      );
      const before = wire.getClientRequestCounts();
      await openArtifactView(page, width);
      await expect(page.getByTestId("companion-stream-unsupported")).toBeVisible();
      await expect(page.getByTestId("companion-stream-unsupported")).toContainText(
        "Update the host to use Stream",
      );
      await expect(page.getByTestId("artifact-card-u2d-report.html")).toBeVisible();
      await expect(page.getByTestId("companion-stream-pending")).toHaveCount(0);
      await expect(page.getByText("Add note", { exact: true })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath("retained-artifacts-upgrade-notice.png") });
      await page.getByTestId("agent-view-chat").click();
      await expectComposerDraft(page, draft);
      await page.getByTestId("agent-view-artifacts").click();
      await openArtifactAndReturn(page, width, draft);
      const after = wire.getClientRequestCounts();
      expect(featureRequestCounts(before)).toEqual({});
      expect(featureRequestCounts(after)).toEqual({});
      await testInfo.attach("absent-artifact-wire", {
        body: JSON.stringify({ collection, serverInfo, snapshots, before, after }, null, 2),
        contentType: "application/json",
      });
      await page.screenshot({ path: testInfo.outputPath("retained-draft-after-file-open.png") });
    } finally {
      await agent.cleanup();
    }
  });
}

test.describe("Agent stream UI", () => {
  test("keeps running agent chrome after page refresh", async ({ page }) => {
    const title = "Running agent refresh";
    const agent = await seedRunningMockAgentWorkspace({
      repoPrefix: "stream-running-refresh-",
      title,
      model: "five-minute-stream",
      initialPrompt: "Stay running while the page refreshes.",
    });
    try {
      await openAgentRoute(page, agent);
      await expectRunningAgentChrome(page, title);

      await page.reload();

      await expectRunningAgentChrome(page, title);
    } finally {
      await agent.cleanup();
    }
  });

  test("auto-scroll sticks to bottom across token bursts", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "stream-scroll-",
      model: "one-minute-stream",
      prompt: "Stream for auto-scroll test.",
    });
    try {
      await awaitAssistantMessage(page);
      await expectScrollFollowsNewContent(page);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps the active Markdown root mounted across streamed text updates", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "stream-markdown-root-",
      model: "one-minute-stream",
      prompt: "Stream for Markdown root stability test.",
    });
    try {
      const assistantMessage = page.getByTestId("assistant-message").last();
      await expect(assistantMessage).toContainText("walking through", { timeout: 30_000 });

      const activeBlock = assistantMessage.locator(":scope > *").last();
      const initialText = (await activeBlock.textContent()) ?? "";
      const activeBlockHandle = await activeBlock.elementHandle();
      if (!activeBlockHandle) {
        throw new Error("Expected the active assistant message to contain a block");
      }
      const markdownRoot = await activeBlock.locator(":scope > *").first().elementHandle();
      if (!markdownRoot) {
        throw new Error("Expected the active assistant block to contain a Markdown root");
      }

      await page.evaluate((block) => {
        const evidence = { addedNodes: 0, characterDataMutations: 0, removedNodes: 0 };
        const observer = new MutationObserver((records) => {
          for (const record of records) {
            evidence.addedNodes += record.addedNodes.length;
            evidence.removedNodes += record.removedNodes.length;
            if (record.type === "characterData") evidence.characterDataMutations += 1;
          }
        });
        observer.observe(block, { characterData: true, childList: true, subtree: true });
        Object.assign(window, {
          __markdownRootEvidence: evidence,
          __markdownRootObserver: observer,
        });
      }, activeBlockHandle);

      await expect
        .poll(async () => ((await activeBlock.textContent()) ?? "").length)
        .toBeGreaterThan(initialText.length + 80);

      const evidence = await page.evaluate((root) => {
        const state = window as typeof window & {
          __markdownRootEvidence?: {
            addedNodes: number;
            characterDataMutations: number;
            removedNodes: number;
          };
          __markdownRootObserver?: MutationObserver;
        };
        state.__markdownRootObserver?.disconnect();
        const messages = document.querySelectorAll('[data-testid="assistant-message"]');
        const message = messages.item(messages.length - 1);
        const block = message?.lastElementChild;
        return {
          ...state.__markdownRootEvidence,
          connected: root.isConnected,
          sameRoot: block?.firstElementChild === root,
        };
      }, markdownRoot);

      await testInfo.attach("markdown-root-stability", {
        body: JSON.stringify(evidence, null, 2),
        contentType: "application/json",
      });
      expect(evidence.connected).toBe(true);
      expect(evidence.sameRoot).toBe(true);
      expect(
        evidence.removedNodes,
        `Streaming Markdown replaced mounted descendants: ${JSON.stringify(evidence)}`,
      ).toBe(0);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps the viewport fixed after the user scrolls away during a stream", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "stream-scroll-away-",
      title: "Scroll-away anchor",
      model: "five-minute-stream",
      initialPrompt: "emit 120 agent stream updates for scroll-away setup.",
    });
    try {
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await openAgentRoute(page, {
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
      });
      await expectComposerVisible(page);
      await agent.client.sendAgentMessage(agent.agentId, "Stream for scroll-away anchor test.");
      await expect(page.getByRole("button", { name: /stop|cancel/i }).first()).toBeVisible({
        timeout: 30_000,
      });
      await awaitAssistantMessage(page);
      await waitForScrollableChat(page, {
        minScrollableDistance: SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE,
        timeout: 30_000,
      });
      const baseline = await scrollChatAwayFromBottom(page, {
        deltaY: -900,
        minDistanceFromBottom: 300,
      });
      await expectScrollStaysFixed(page, baseline, { durationMs: 30_000 });

      const finalMetrics = await readScrollMetrics(page);
      expect(finalMetrics.contentHeight).toBeGreaterThan(baseline.contentHeight);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps the viewport fixed when delayed authoritative history arrives after scroll-away", async ({
    page,
    withWorkspace,
  }) => {
    test.setTimeout(180_000);
    const timelineGate = await delayCreatedAgentInitialTailResponse(page);
    const workspace = await withWorkspace({
      prefix: "stream-scroll-away-delayed-history-",
    });
    await workspace.navigateTo();
    await clickNewChat(page);
    await page.getByText("Model defaults are still loading").waitFor({
      state: "hidden",
      timeout: 30_000,
    });
    await expectComposerVisible(page);
    await selectModel(page, "Five minute stream");

    const prompt = "Stream for delayed authoritative history scroll-away test.";
    const composer = page.getByRole("textbox", { name: "Message agent..." }).first();
    await composer.fill(prompt);
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText(prompt, { exact: true }).first().waitFor({
      state: "visible",
      timeout: 30_000,
    });
    await timelineGate.waitForCreatedAgent();
    await timelineGate.waitForDelayedResponse();
    await expect(page.getByRole("button", { name: /stop|cancel/i }).first()).toBeVisible({
      timeout: 30_000,
    });
    // Reasoning rows collapse when the mock starts its next assistant response. Wait past
    // that transition so their temporary height cannot satisfy the scroll-away setup.
    await awaitAssistantMessage(page, "Now I have a clearer picture.");
    await waitForScrollableChat(page, {
      minScrollableDistance: SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE,
      timeout: 45_000,
    });
    const baseline = await scrollChatAwayFromBottom(page, {
      deltaY: -900,
      minDistanceFromBottom: 300,
    });

    timelineGate.release();
    await timelineGate.waitForForwardedResponse();
    await expectScrollStaysFixed(page, baseline);
  });

  test("keeps tool calls clickable beside the scroll-to-bottom button", async ({ page }) => {
    test.setTimeout(60_000);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "stream-scroll-button-hit-area-",
      title: "Scroll button hit area",
      model: "ten-second-stream",
      initialPrompt: "Stream enough content to exercise the scroll button hit area.",
    });
    try {
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await openAgentRoute(page, {
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
      });
      await waitForScrollableChat(page, {
        minScrollableDistance: SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE,
        timeout: 30_000,
      });

      const hitArea = await clickToolCallBesideScrollToBottomButton(page);

      expect(hitArea).toEqual({
        outsideButton: true,
        toolCallReceivesPointer: true,
        withinButtonBand: true,
      });
    } finally {
      await agent.cleanup();
    }
  });

  test("working-indicator transitions to copy-button when stream ends", async ({ page }) => {
    test.setTimeout(60_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "stream-indicator-",
      model: "ten-second-stream",
      prompt: "Stream briefly for indicator transition test.",
    });
    try {
      await awaitAssistantMessage(page);
      await expectInlineWorkingIndicator(page);
      await expectAgentIdle(page, 30_000);
      await scrollAgentChatToBottom(page);
      await expectTurnCopyButton(page);
    } finally {
      await agent.cleanup();
    }
  });

  test("shows elapsed timer on first app-created running turn", async ({ page, withWorkspace }) => {
    test.setTimeout(90_000);
    const workspace = await withWorkspace({ prefix: "stream-first-app-turn-timer-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await page.getByText("Model defaults are still loading").waitFor({
      state: "hidden",
      timeout: 30_000,
    });
    const prompt = "Stream briefly for first app-created turn timer test.";
    const composer = page.getByRole("textbox", { name: "Message agent..." }).first();
    await composer.fill(prompt);
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText(prompt, { exact: true }).first().waitFor({ state: "visible" });
    await awaitAssistantMessage(page);
    await expectInlineWorkingIndicator(page);
    await page.getByTestId("turn-working-elapsed").waitFor({ state: "visible", timeout: 5_000 });
  });
});

test("reveals Thinking paragraph breaks with the next paragraph", async ({ page }) => {
  const firstParagraph = "Diagnostic first paragraph.";
  const secondParagraph = "Diagnostic second paragraph.";
  await page.addInitScript(() => {
    localStorage.setItem(
      "@paseo:app-settings",
      JSON.stringify({ autoExpandReasoning: true, chatDisplay: "full" }),
    );
  });
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "thinking-paragraphs-",
    title: "Thinking paragraphs",
  });
  try {
    await openAgentRoute(page, agent);
    await expectComposerVisible(page);
    const trace = await page.getByTestId("agent-chat-scroll").evaluateHandle((scroll, first) => {
      const samples: string[] = [];
      const observer = new MutationObserver(() => {
        const text = [...scroll.querySelectorAll('[data-testid="tool-call-badge"] *')].find(
          (entry) => entry.childElementCount === 0 && entry.textContent?.startsWith(first),
        )?.textContent;
        if (text && samples.at(-1) !== text) samples.push(text);
      });
      observer.observe(scroll, { childList: true, characterData: true, subtree: true });
      return { samples, observer };
    }, firstParagraph);
    try {
      await agent.client.sendAgentMessage(agent.agentId, "Stream separate Thinking paragraphs.");
      await expect(page.getByText(secondParagraph, { exact: false })).toBeVisible();
      const samples = await trace.evaluate((recording) => recording.samples);
      expect(samples).toContain(firstParagraph);
      expect(samples).toContain(`${firstParagraph}\n\n${secondParagraph}`);
      expect(samples.filter((text) => text.endsWith("\n"))).toEqual([]);
    } finally {
      await trace.evaluate(({ observer }) => observer.disconnect());
      await trace.dispose();
    }
  } finally {
    await agent.cleanup();
  }
});
