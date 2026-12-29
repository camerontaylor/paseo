import { isDeepStrictEqual } from "node:util";
import type { ToolPolicy, ToolRef } from "@getpaseo/protocol/agent-types";

import { PASEO_MCP_SERVER_NAME } from "./agent/runtime-mcp-config.js";

// The speak tool as providers ask about it: over MCP, as a native tool, and as OpenCode names it.
const VOICE_SPEAK_TOOLS: ToolRef[] = [
  { kind: "mcp", server: PASEO_MCP_SERVER_NAME, tool: "speak" },
  { kind: "tool", name: "speak" },
  { kind: "tool", name: "paseo_speak" },
];

const VOICE_PROMPT_BLOCK_START = "<paseo_voice_mode>";
const VOICE_PROMPT_BLOCK_END = "</paseo_voice_mode>";

/**
 * Applied only when an agent is naturally created or resumed with Paseo tools.
 * Voice attachment no longer rewrites the running session: the agent keeps its
 * prompt, and speak is simply available whenever audio is attached.
 */
export const VOICE_AVAILABLE_INSTRUCTION =
  "When Paseo voice is attached, speak can read a concise response aloud. Keep the answer visible in chat too. Voice can attach or detach while you work; continue the current turn and tool calls without changing course.";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeVoicePromptBlockRegex(): RegExp {
  return new RegExp(
    `${escapeRegExp(VOICE_PROMPT_BLOCK_START)}[\\s\\S]*?${escapeRegExp(VOICE_PROMPT_BLOCK_END)}`,
    "g",
  );
}

export function stripVoiceModeSystemPrompt(existing?: string): string | undefined {
  const trimmed = existing?.trim();
  if (!trimmed) {
    return undefined;
  }
  const stripped = trimmed.replace(makeVoicePromptBlockRegex(), "").trim();
  return stripped.length > 0 ? stripped : undefined;
}

export function buildVoiceModeToolPolicy(base: ToolPolicy | undefined): ToolPolicy {
  return { ...base, preapproved: [...(base?.preapproved ?? []), ...VOICE_SPEAK_TOOLS] };
}

export function stripVoiceModeToolPolicy(existing: ToolPolicy | undefined): ToolPolicy | undefined {
  if (!existing) return undefined;
  // Voice appends its approvals as one block. A caller's own speak approval is not part of it.
  const kept = existing.preapproved.length - VOICE_SPEAK_TOOLS.length;
  if (!isDeepStrictEqual(existing.preapproved.slice(kept), VOICE_SPEAK_TOOLS)) return existing;
  if (kept === 0 && !existing.unmatched && !existing.denyMessage) return undefined;
  return { ...existing, preapproved: existing.preapproved.slice(0, kept) };
}

export function wrapSpokenInput(text: string): string {
  return `<spoken-input>\n${text}\n</spoken-input>\n<instruction>This message was spoken by the user. The user may not be looking at the chat; use speak when audio is attached, and keep a readable reply in the chat.</instruction>`;
}

export function buildVoiceAgentMcpServerConfig(params: {
  command: string;
  baseArgs: string[];
  socketPath: string;
  env?: Record<string, string>;
}): {
  type: "stdio";
  command: string;
  args: string[];
  env?: Record<string, string>;
} {
  return {
    type: "stdio",
    command: params.command,
    args: [...params.baseArgs, "--socket", params.socketPath],
    ...(params.env ? { env: params.env } : {}),
  };
}
