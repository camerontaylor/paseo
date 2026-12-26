import { normalizeInlinePathTarget, type InlinePathTarget } from "./parse";
import {
  normalizeWorkspaceFileLocation,
  type WorkspaceFileLocation,
  type OpenFileDisposition,
} from "@/workspace/file-open";
import { isAbsolutePath } from "@/utils/path";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import { resolveMissingNestedRelativeFile, type GetDirectorySuggestions } from "./resolver";

interface PathOpenInput {
  file?: string;
  directory: string;
  lineStart?: number;
  workspaceRoot: string;
  client: { listDirectory(root: string, path: string): Promise<unknown> } | null;
}

type PathOpenTarget =
  | { kind: "file" }
  | { kind: "directory"; directoryPath: string }
  | { kind: "outsideDirectory"; directoryPath: string };

// Workspace paths arrive relative to the root; anything still absolute or
// home-relative lives outside it, where the Files panel cannot list it.
function isOutsideWorkspacePath(pathValue: string): boolean {
  return isAbsolutePath(pathValue) || pathValue === "~" || pathValue.startsWith("~/");
}

/** Resolve folders from filesystem facts, including names that contain dots. */
export async function resolveInlinePathOpen(input: PathOpenInput): Promise<PathOpenTarget> {
  if (!input.file) {
    return isOutsideWorkspacePath(input.directory)
      ? { kind: "outsideDirectory", directoryPath: input.directory }
      : { kind: "directory", directoryPath: input.directory };
  }
  if (input.lineStart !== undefined || !input.workspaceRoot.trim() || !input.client) {
    return { kind: "file" };
  }
  const outside = isOutsideWorkspacePath(input.file);
  const probe = outside
    ? resolveFilePreviewReadTarget({ path: input.file, workspaceRoot: input.workspaceRoot })
    : { cwd: input.workspaceRoot, path: input.file };
  if (!probe) return { kind: "file" };
  try {
    await input.client.listDirectory(probe.cwd, probe.path);
  } catch {
    return { kind: "file" };
  }
  return {
    kind: outside ? "outsideDirectory" : "directory",
    directoryPath: input.file,
  };
}

export type InlinePathDestination =
  | { kind: "file"; location: WorkspaceFileLocation }
  | { kind: "directory"; path: string }
  | { kind: "outsideDirectory"; path: string };

/** What a path reference points at, as opening it would find it. */
export async function resolveInlinePathDestination(input: {
  target: InlinePathTarget;
  workspaceRoot: string;
  sourceCwd?: string;
  client: {
    listDirectory(root: string, path: string): Promise<unknown>;
    getDirectorySuggestions: GetDirectorySuggestions;
  } | null;
  resolveRelativeFiles?: boolean;
  preserveResolvedFilePath?: boolean;
}): Promise<InlinePathDestination | null> {
  const { target, workspaceRoot, client } = input;
  const normalizeOptions = { sourceCwd: input.sourceCwd ?? workspaceRoot, workspaceRoot };
  const normalized = normalizeInlinePathTarget(target.path, normalizeOptions);
  if (!normalized || "error" in normalized) return null;
  const destination = await resolveInlinePathOpen({
    ...normalized,
    lineStart: target.lineStart,
    workspaceRoot,
    client,
  });
  if (destination.kind !== "file") {
    return { kind: destination.kind, path: destination.directoryPath };
  }
  if (!normalized.file) return null;
  const resolvedTarget =
    input.resolveRelativeFiles && client
      ? await resolveMissingNestedRelativeFile({
          target,
          workspaceRoot,
          getDirectorySuggestions: client.getDirectorySuggestions.bind(client),
        })
      : target;
  const resolved = normalizeInlinePathTarget(resolvedTarget.path, normalizeOptions);
  if (!resolved || "error" in resolved || !resolved.file) return null;
  const location = normalizeWorkspaceFileLocation({
    path: input.preserveResolvedFilePath ? resolvedTarget.path : resolved.file,
    lineStart: resolvedTarget.lineStart,
    lineEnd: resolvedTarget.lineEnd,
  });
  return location ? { kind: "file", location } : null;
}

interface InlinePathOpenerInput {
  pendingOpens?: "latest" | "all";
  workspaceRoot: string;
  sourceCwd?: string;
  onError?: (error: "pathUnavailable" | "outsideWorkspaceDirectory" | null) => void;
  client: (PathOpenInput["client"] & { getDirectorySuggestions?: GetDirectorySuggestions }) | null;
  resolveRelativeFiles?: boolean;
  preserveResolvedFilePath?: boolean;
  openFile: (location: WorkspaceFileLocation, disposition: OpenFileDisposition) => void;
  openDirectory: (path: string) => void;
  openOutsideDirectory: (path: string) => void;
}

/** A relative file the workspace does not hold may still exist under a nested project. */
async function resolveOpenTarget(
  input: InlinePathOpenerInput,
  target: InlinePathTarget,
): Promise<InlinePathTarget> {
  if (!input.resolveRelativeFiles || !input.client?.getDirectorySuggestions) return target;
  return await resolveMissingNestedRelativeFile({
    target,
    workspaceRoot: input.workspaceRoot,
    getDirectorySuggestions: input.client.getDirectorySuggestions.bind(input.client),
  });
}

/** Null when the resolved path is not a file this workspace can open. */
function resolveOpenLocation(
  input: InlinePathOpenerInput,
  resolvedTarget: InlinePathTarget,
  normalizeOptions: { sourceCwd: string; workspaceRoot: string },
): WorkspaceFileLocation | null {
  const resolved = normalizeInlinePathTarget(resolvedTarget.path, normalizeOptions);
  if (!resolved || "error" in resolved || !resolved.file) return null;
  return normalizeWorkspaceFileLocation({
    path: input.preserveResolvedFilePath ? resolvedTarget.path : resolved.file,
    lineStart: resolvedTarget.lineStart,
    lineEnd: resolvedTarget.lineEnd,
  });
}

export function createInlinePathOpener(input: InlinePathOpenerInput) {
  let generation = 0;
  return {
    async open(target: InlinePathTarget, disposition: OpenFileDisposition) {
      if (input.pendingOpens !== "all") generation += 1;
      const ownGeneration = generation;
      const normalizeOptions = {
        sourceCwd: input.sourceCwd ?? input.workspaceRoot,
        workspaceRoot: input.workspaceRoot,
      };
      const normalized = normalizeInlinePathTarget(target.path, normalizeOptions);
      if (!normalized) {
        input.onError?.("pathUnavailable");
        return;
      }
      if ("error" in normalized) {
        input.onError?.(normalized.error);
        return;
      }
      input.onError?.(null);
      const destination = await resolveInlinePathOpen({
        ...normalized,
        lineStart: target.lineStart,
        workspaceRoot: input.workspaceRoot,
        client: input.client,
      });
      if (ownGeneration !== generation) return;
      if (destination.kind === "directory") {
        input.openDirectory(destination.directoryPath);
      } else if (destination.kind === "outsideDirectory") {
        input.openOutsideDirectory(destination.directoryPath);
      } else if (normalized.file) {
        const resolvedTarget = await resolveOpenTarget(input, target);
        if (ownGeneration !== generation) return;
        const location = resolveOpenLocation(input, resolvedTarget, normalizeOptions);
        if (location) input.openFile(location, disposition);
      }
    },
    cancel() {
      generation += 1;
    },
  };
}
