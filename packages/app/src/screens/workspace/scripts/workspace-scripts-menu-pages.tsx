import { useCallback, useMemo, type ReactElement } from "react";
import { View } from "react-native";
import Copy from "lucide-react-native/icons/copy";
import ExternalLink from "lucide-react-native/icons/external-link";
import Eye from "lucide-react-native/icons/eye";
import Play from "lucide-react-native/icons/play";
import Radio from "lucide-react-native/icons/radio";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import Square from "lucide-react-native/icons/square";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSubTrigger,
  type MenuPageDefinition,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { useFetchQuery } from "@/data/query";
import type { Theme } from "@/styles/theme";
import { openExternalUrl } from "@/utils/open-external-url";
import { openServiceUrl } from "@/utils/open-service-url";
import { stripUrlProtocol } from "@/utils/workspace-script-links";
import { ExitCodeBadge, ScriptIcon } from "./script-marks";
import { scriptToneColorMapping, summarizeScripts, type ScriptsSummary } from "./script-status";
import { TunnelProvidersPage } from "./tunnel-picker-page";
import type { WorkspaceScriptActions } from "./use-workspace-script-actions";

type WorkspaceScript = WorkspaceDescriptor["scripts"][number];

const ThemedPlay = withUnistyles(Play);
const ThemedEye = withUnistyles(Eye);
const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedRadio = withUnistyles(Radio);
const ThemedSquareTerminal = withUnistyles(SquareTerminal);
const ThemedCopy = withUnistyles(Copy);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedSquare = withUnistyles(Square);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const playFillTransparent = { fill: "transparent" };

const ROW_ICON_SIZE = 16;
const TRAILING_ICON_SIZE = 14;

const OPEN_SERVICE_ICON = <ThemedEye size={ROW_ICON_SIZE} uniProps={mutedColorMapping} />;
const OPEN_TUNNEL_ICON = <ThemedExternalLink size={ROW_ICON_SIZE} uniProps={mutedColorMapping} />;
const TUNNEL_ICON = <ThemedRadio size={ROW_ICON_SIZE} uniProps={mutedColorMapping} />;
const VIEW_TERMINAL_ICON = (
  <ThemedSquareTerminal size={ROW_ICON_SIZE} uniProps={mutedColorMapping} />
);
const COPY_URL_ICON = <ThemedCopy size={ROW_ICON_SIZE} uniProps={mutedColorMapping} />;
const RESTART_ICON = <ThemedRotateCw size={ROW_ICON_SIZE} uniProps={mutedColorMapping} />;
const STOP_ICON = <ThemedSquare size={ROW_ICON_SIZE} uniProps={mutedColorMapping} />;
const RUN_ICON = (
  <ThemedPlay size={ROW_ICON_SIZE} uniProps={mutedColorMapping} {...playFillTransparent} />
);
const CONNECTING_ICON = <ThemedLoadingSpinner size={14} uniProps={mutedColorMapping} />;

const SCRIPTS_PAGE_ID = "workspace-scripts";

function scriptPageId(scriptName: string): string {
  return `${SCRIPTS_PAGE_ID}/${scriptName}`;
}

/** Discovered package scripts carry the package's own script name. */
function scriptLabel(script: WorkspaceScript): string {
  return script.packageJson?.script ?? script.scriptName;
}

function scriptTunnelPageId(scriptName: string): string {
  return `${SCRIPTS_PAGE_ID}/${scriptName}/tunnel`;
}
export interface UseWorkspaceScriptsMenuPagesInput {
  serverId: string;
  workspaceId: string;
  actions: WorkspaceScriptActions;
  scripts: WorkspaceDescriptor["scripts"];
  liveTerminalIds: readonly string[];
  onViewTerminal: (terminalId: string) => void;
  onOpenUrlInBrowserTab: (url: string) => void;
  /** Package-script discovery runs only while the owning menu is open. */
  menuOpen?: boolean;
}

export interface WorkspaceScriptsMenuPages {
  /** The root row that leads to the scripts page. Null when the workspace has no scripts. */
  trigger: ReactElement | null;
  pages: MenuPageDefinition[];
  /** A running service reports unhealthy, so the menu's own trigger should say so. */
  needsAttention: boolean;
}

/**
 * Workspace scripts as pages of a sheet menu: a Scripts row on the root, a page listing every
 * script, one page per script, and a tunnel provider picker page for running services.
 *
 * Every script gets a page whether or not it runs, so stopping one from its own page flips that
 * page to its stopped state instead of pulling it out from under the user.
 *
 * The workspace screen owns the actions so a restart finishes across menu and header changes.
 */
export function useWorkspaceScriptsMenuPages({
  actions,
  serverId,
  workspaceId,
  scripts: workspaceScripts,
  liveTerminalIds,
  onViewTerminal,
  onOpenUrlInBrowserTab,
  menuOpen = false,
}: UseWorkspaceScriptsMenuPagesInput): WorkspaceScriptsMenuPages {
  const { t } = useTranslation();
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  // COMPAT(packageJsonScripts): added in fork v0.10.1, remove gate after 2027-04-01.
  const supportsPackages = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.packageJsonScripts === true,
  );
  const packageQuery = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 0,
    queryKey: ["workspace-package-scripts", serverId, workspaceId],
    enabled: menuOpen && supportsPackages && client !== null,
    queryFn: async () => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const result = await client.listWorkspaceScripts(workspaceId);
      if (result.error) throw new Error(result.error);
      return { scripts: result.scripts ?? [] };
    },
  });
  const scripts = useMemo(() => {
    if (!packageQuery.data) return workspaceScripts;
    const live = new Map(workspaceScripts.map((script) => [script.scriptName, script]));
    const discovered = packageQuery.data.scripts.filter((script) => script.packageJson);
    const packageIds = new Set(discovered.map((script) => script.scriptName));
    const configured = workspaceScripts.filter(
      (script) =>
        !script.packageJson ||
        (script.lifecycle === "running" && !packageIds.has(script.scriptName)),
    );
    return [...configured, ...discovered.map((script) => live.get(script.scriptName) ?? script)];
  }, [packageQuery.data, workspaceScripts]);
  const retryDiscovery = useCallback(() => {
    void packageQuery.refetch();
  }, [packageQuery]);
  const discovery = useMemo(
    () => ({
      fetching: packageQuery.isFetching,
      error: packageQuery.isError ? packageQuery.error.message : null,
    }),
    [packageQuery.error, packageQuery.isError, packageQuery.isFetching],
  );

  const summary = useMemo(() => summarizeScripts(scripts), [scripts]);

  const trigger = useMemo(
    () =>
      scripts.length === 0 && !supportsPackages ? null : <ScriptsMenuTrigger summary={summary} />,
    [scripts.length, summary, supportsPackages],
  );

  const pages = useMemo<MenuPageDefinition[]>(() => {
    const liveTerminalIdSet = new Set(liveTerminalIds);
    const entries: MenuPageDefinition[] = [];
    // The trigger shows on a capable host even before discovery returns, so the Scripts page has
    // to exist too; its own loading, error and empty rows keep the target valid and the failure
    // visible.
    if (scripts.length > 0 || supportsPackages) {
      entries.push({
        id: SCRIPTS_PAGE_ID,
        title: t("workspace.scripts.title"),
        content: (
          <ScriptsPage
            scripts={scripts}
            actions={actions}
            discovery={discovery}
            onRetryDiscovery={retryDiscovery}
          />
        ),
      });
    }
    entries.push(
      ...scripts.map((script) => ({
        id: scriptPageId(script.scriptName),
        title: scriptLabel(script),
        content: (
          <ScriptPage
            script={script}
            actions={actions}
            liveTerminalId={
              script.terminalId && liveTerminalIdSet.has(script.terminalId)
                ? script.terminalId
                : null
            }
            onViewTerminal={onViewTerminal}
            onOpenUrlInBrowserTab={onOpenUrlInBrowserTab}
          />
        ),
      })),
      ...(actions.supportsTunnels
        ? scripts
            .filter(
              (script) =>
                script.type === "service" &&
                script.lifecycle === "running" &&
                script.port !== null &&
                !script.tunnel &&
                !actions.isOpeningTunnel(script.scriptName),
            )
            .map((script) => ({
              id: scriptTunnelPageId(script.scriptName),
              title: t("workspace.scripts.tunnel.title"),
              content: <TunnelProvidersPage script={script} actions={actions} />,
            }))
        : []),
    );
    return entries;
  }, [
    actions,
    liveTerminalIds,
    discovery,
    onOpenUrlInBrowserTab,
    onViewTerminal,
    retryDiscovery,
    scripts,
    supportsPackages,
    t,
  ]);
  return { trigger, pages, needsAttention: summary.tone === "unhealthy" };
}

/** The root row: ▶ in the colour of the whole set, and what is running as its value. */
function ScriptsMenuTrigger({ summary }: { summary: ScriptsSummary }): ReactElement {
  const { t } = useTranslation();
  const leading = useMemo(
    () => (
      <ThemedPlay
        size={ROW_ICON_SIZE}
        uniProps={scriptToneColorMapping(summary.tone)}
        {...playFillTransparent}
      />
    ),
    [summary.tone],
  );
  const [onlyRunning] = summary.running;
  const value =
    summary.running.length > 1
      ? t("workspace.scripts.states.runningCount", { count: summary.running.length })
      : onlyRunning;
  return (
    <DropdownMenuSubTrigger
      id={SCRIPTS_PAGE_ID}
      value={value}
      leading={leading}
      testID="workspace-header-scripts"
    >
      {t("workspace.scripts.title")}
    </DropdownMenuSubTrigger>
  );
}

function ScriptsPage({
  scripts,
  actions,
  discovery,
  onRetryDiscovery,
}: {
  scripts: WorkspaceDescriptor["scripts"];
  actions: WorkspaceScriptActions;
  discovery: { fetching: boolean; error: string | null };
  onRetryDiscovery: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <>
      {scripts.map((script) =>
        script.lifecycle === "running" ? (
          <RunningScriptRow key={script.scriptName} script={script} />
        ) : (
          <StoppedScriptRow key={script.scriptName} script={script} actions={actions} />
        ),
      )}
      {discovery.fetching ? <DropdownMenuLabel>{t("common.loading")}</DropdownMenuLabel> : null}
      {discovery.error ? (
        <DropdownMenuItem
          description={discovery.error}
          closeOnSelect={false}
          onSelect={onRetryDiscovery}
          testID="workspace-scripts-discovery-retry"
        >
          {t("common.actions.retry")}
        </DropdownMenuItem>
      ) : null}
      {scripts.length === 0 && !discovery.fetching && !discovery.error ? (
        <DropdownMenuLabel>{t("workspace.scripts.states.empty")}</DropdownMenuLabel>
      ) : null}
    </>
  );
}

function RunningScriptRow({ script }: { script: WorkspaceScript }): ReactElement {
  const { t } = useTranslation();
  const leading = useMemo(() => <ScriptIcon script={script} size={ROW_ICON_SIZE} />, [script]);
  return (
    <DropdownMenuSubTrigger
      id={scriptPageId(script.scriptName)}
      value={t("workspace.scripts.states.running")}
      leading={leading}
      testID={`workspace-scripts-row-${script.scriptName}`}
    >
      {scriptLabel(script)}
    </DropdownMenuSubTrigger>
  );
}

/** Pressing a stopped script runs it. Starting opens its terminal tab, so the sheet closes. */
function StoppedScriptRow({
  script,
  actions,
}: {
  script: WorkspaceScript;
  actions: WorkspaceScriptActions;
}): ReactElement {
  const { start } = actions;
  const handleSelect = useCallback(() => start(script.scriptName), [start, script.scriptName]);
  const exitCode = script.exitCode ?? null;
  const leading = useMemo(() => <ScriptIcon script={script} size={ROW_ICON_SIZE} />, [script]);
  const trailing = useMemo(
    () => (
      <View style={styles.trailing}>
        {exitCode === null ? null : <ExitCodeBadge code={exitCode} />}
        <ThemedPlay
          size={TRAILING_ICON_SIZE}
          uniProps={mutedColorMapping}
          {...playFillTransparent}
        />
      </View>
    ),
    [exitCode],
  );
  return (
    <DropdownMenuItem
      leading={leading}
      trailing={trailing}
      disabled={actions.isStartPending}
      onSelect={handleSelect}
      testID={`workspace-scripts-row-${script.scriptName}`}
    >
      {scriptLabel(script)}
    </DropdownMenuItem>
  );
}

interface ScriptPageProps {
  script: WorkspaceScript;
  actions: WorkspaceScriptActions;
  liveTerminalId: string | null;
  onViewTerminal: (terminalId: string) => void;
  onOpenUrlInBrowserTab: (url: string) => void;
}

function ScriptPage(props: ScriptPageProps): ReactElement {
  return props.script.lifecycle === "running" ? (
    <RunningScriptPage {...props} />
  ) : (
    <StoppedScriptPage script={props.script} actions={props.actions} />
  );
}

function RunningScriptTunnelItems({
  script,
  actions,
}: {
  script: WorkspaceScript;
  actions: WorkspaceScriptActions;
}): ReactElement {
  const { t } = useTranslation();
  const { scriptName, tunnel } = script;
  const isOpening = actions.isOpeningTunnel(scriptName);
  const isClosing = actions.isClosingTunnel(scriptName);
  const inlineError = actions.getTunnelError(scriptName);
  const { copyUrl, closeTunnel } = actions;

  const readyUrl = tunnel?.state === "ready" ? tunnel.url : null;
  const readyLabel = readyUrl ? stripUrlProtocol(readyUrl) : null;

  const handleOpenTunnel = useCallback(() => {
    if (readyUrl) void openExternalUrl(readyUrl);
  }, [readyUrl]);
  const handleCopyTunnel = useCallback(() => {
    if (readyUrl && readyLabel) copyUrl({ url: readyUrl, label: readyLabel });
  }, [copyUrl, readyLabel, readyUrl]);
  const handleStopTunnel = useCallback(() => {
    closeTunnel(script);
  }, [closeTunnel, script]);

  if (!tunnel && !isOpening) {
    return (
      <>
        <DropdownMenuSubTrigger
          id={scriptTunnelPageId(scriptName)}
          leading={TUNNEL_ICON}
          testID={`workspace-script-${scriptName}-tunnel`}
        >
          {t("workspace.scripts.tunnel.title")}
        </DropdownMenuSubTrigger>
        {inlineError ? <DropdownMenuHint>{inlineError}</DropdownMenuHint> : null}
      </>
    );
  }

  if (tunnel?.state === "ready" && readyUrl && readyLabel) {
    const openDescription =
      tunnel.stability === "ephemeral"
        ? `${readyLabel} · ${t("workspace.scripts.tunnel.ephemeralNote")}`
        : readyLabel;
    return (
      <>
        <DropdownMenuItem
          leading={OPEN_TUNNEL_ICON}
          description={openDescription}
          onSelect={handleOpenTunnel}
          testID={`workspace-script-${scriptName}-tunnel-open`}
        >
          {t("workspace.scripts.tunnel.openUrl")}
        </DropdownMenuItem>
        <DropdownMenuItem
          leading={COPY_URL_ICON}
          onSelect={handleCopyTunnel}
          testID={`workspace-script-${scriptName}-tunnel-copy`}
        >
          {t("workspace.scripts.tunnel.copyUrl")}
        </DropdownMenuItem>
        <DropdownMenuItem
          leading={STOP_ICON}
          disabled={isClosing}
          closeOnSelect={false}
          onSelect={handleStopTunnel}
          testID={`workspace-script-${scriptName}-tunnel-stop`}
        >
          {t("workspace.scripts.tunnel.stop")}
        </DropdownMenuItem>
      </>
    );
  }

  if (tunnel?.state === "error") {
    return (
      <>
        <DropdownMenuHint>
          {tunnel.error ?? t("workspace.scripts.tunnel.errorFallback")}
        </DropdownMenuHint>
        <DropdownMenuItem
          leading={STOP_ICON}
          disabled={isClosing}
          closeOnSelect={false}
          onSelect={handleStopTunnel}
          testID={`workspace-script-${scriptName}-tunnel-stop`}
        >
          {t("workspace.scripts.tunnel.stop")}
        </DropdownMenuItem>
      </>
    );
  }

  const statusText =
    tunnel?.state === "reconnecting"
      ? t("workspace.scripts.tunnel.reconnecting")
      : t("workspace.scripts.tunnel.connecting");
  const providerLabel = tunnel ? actions.getTunnelProviderLabel(tunnel.providerId) : undefined;

  return (
    <>
      <DropdownMenuItem disabled leading={CONNECTING_ICON} description={providerLabel}>
        {statusText}
      </DropdownMenuItem>
      {tunnel ? (
        <DropdownMenuItem
          leading={STOP_ICON}
          disabled={isClosing}
          closeOnSelect={false}
          onSelect={handleStopTunnel}
          testID={`workspace-script-${scriptName}-tunnel-stop`}
        >
          {t("workspace.scripts.tunnel.stop")}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/**
 * Rows that open something — the service, the terminal, the clipboard toast — close the sheet.
 * Stop and tunnel controls stay: the page is where their result shows.
 */
function RunningScriptPage({
  script,
  actions,
  liveTerminalId,
  onViewTerminal,
  onOpenUrlInBrowserTab,
}: ScriptPageProps): ReactElement {
  const { t } = useTranslation();
  const { scriptName } = script;
  const localLink = actions.resolveLocalLink(script);
  const { stop, restart, copyUrl } = actions;
  const showTunnelSection =
    actions.supportsTunnels && script.type === "service" && script.port !== null;

  const handleOpenService = useCallback(() => {
    if (!localLink) return;
    void openServiceUrl(localLink.url, {
      openInApp: onOpenUrlInBrowserTab,
      serverId: actions.serverId,
    });
  }, [actions.serverId, localLink, onOpenUrlInBrowserTab]);
  const handleViewTerminal = useCallback(() => {
    if (liveTerminalId) onViewTerminal(liveTerminalId);
  }, [liveTerminalId, onViewTerminal]);
  const handleCopyUrl = useCallback(() => {
    if (localLink) copyUrl(localLink);
  }, [localLink, copyUrl]);
  const handleRestart = useCallback(() => restart(scriptName), [restart, scriptName]);
  const handleStop = useCallback(() => stop(scriptName), [stop, scriptName]);

  return (
    <>
      {localLink ? (
        <DropdownMenuItem
          leading={OPEN_SERVICE_ICON}
          onSelect={handleOpenService}
          testID={`workspace-script-${scriptName}-open`}
        >
          {t("workspace.scripts.actions.openService")}
        </DropdownMenuItem>
      ) : null}
      {liveTerminalId ? (
        <DropdownMenuItem
          leading={VIEW_TERMINAL_ICON}
          onSelect={handleViewTerminal}
          testID={`workspace-script-${scriptName}-view`}
        >
          {t("workspace.scripts.actions.view")}
        </DropdownMenuItem>
      ) : null}
      {localLink ? (
        <DropdownMenuItem
          leading={COPY_URL_ICON}
          description={localLink.label}
          onSelect={handleCopyUrl}
          testID={`workspace-script-${scriptName}-copy`}
        >
          {t("workspace.scripts.actions.copyUrl")}
        </DropdownMenuItem>
      ) : null}
      {showTunnelSection ? (
        <>
          <DropdownMenuSeparator />
          <RunningScriptTunnelItems script={script} actions={actions} />
          <DropdownMenuSeparator />
        </>
      ) : null}
      <DropdownMenuItem
        leading={RESTART_ICON}
        disabled={actions.isStopPending}
        onSelect={handleRestart}
        testID={`workspace-script-${scriptName}-restart`}
      >
        {t("workspace.scripts.actions.restart")}
      </DropdownMenuItem>
      <DropdownMenuItem
        leading={STOP_ICON}
        disabled={actions.isStopPending}
        closeOnSelect={false}
        onSelect={handleStop}
        testID={`workspace-script-${scriptName}-stop`}
      >
        {t("workspace.scripts.actions.stop")}
      </DropdownMenuItem>
    </>
  );
}

function StoppedScriptPage({
  script,
  actions,
}: {
  script: WorkspaceScript;
  actions: WorkspaceScriptActions;
}): ReactElement {
  const { t } = useTranslation();
  const { start } = actions;
  const handleRun = useCallback(() => start(script.scriptName), [start, script.scriptName]);
  const exitCode = script.exitCode ?? null;
  const trailing = useMemo(
    () => (exitCode === null ? null : <ExitCodeBadge code={exitCode} />),
    [exitCode],
  );
  return (
    <DropdownMenuItem
      leading={RUN_ICON}
      trailing={trailing}
      disabled={actions.isStartPending}
      onSelect={handleRun}
      testID={`workspace-script-${script.scriptName}-run`}
    >
      {t("workspace.scripts.actions.run")}
    </DropdownMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
}));
