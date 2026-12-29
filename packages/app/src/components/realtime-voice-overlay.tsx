import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Mic from "lucide-react-native/icons/mic";
import MicOff from "lucide-react-native/icons/mic-off";
import PhoneOff from "lucide-react-native/icons/phone-off";
import Square from "lucide-react-native/icons/square";
import { FOOTER_HEIGHT } from "@/constants/layout";
import { useVoiceTelemetry } from "@/contexts/voice-context";
import type { VoiceFailureKind } from "@/voice/voice-failure";
import { isVoiceFailureBlocking } from "@/voice/voice-failure";
import type { VoiceInputStatus } from "@/voice/voice-runtime";
import type { Theme } from "@/styles/theme";
import { VolumeMeter } from "./volume-meter";

const VoiceMic = withUnistyles(Mic);
const VoiceMicOff = withUnistyles(MicOff);
const VoicePhoneOff = withUnistyles(PhoneOff);
const VoiceSquare = withUnistyles(Square);
const VoiceSpinner = withUnistyles(LoadingSpinner);
const whiteIcon = (theme: Theme) => ({
  size: theme.iconSize.lg,
  color: theme.colors.palette.white,
});
const filledWhiteIcon = (theme: Theme) => ({
  ...whiteIcon(theme),
  fill: theme.colors.palette.white,
});
const muteIcon = (theme: Theme) => ({ size: theme.iconSize.lg, color: theme.colors.foreground });
const whiteSpinner = (theme: Theme) => ({ color: theme.colors.palette.white });

interface RealtimeVoiceOverlayProps {
  isMuted: boolean;
  isSwitching: boolean;
  failure: VoiceFailureKind | null;
  lastInputStatus?: VoiceInputStatus | null;
  isAgentRunning?: boolean;
  isCancellingAgent?: boolean;
  onToggleMute: () => void;
  onStop: () => void;
  onCancelAgent?: () => void;
}

const OVERLAY_BUTTON_SIZE = 44;
const OVERLAY_VERTICAL_PADDING = (FOOTER_HEIGHT - OVERLAY_BUTTON_SIZE) / 2;
const inputStatusLabels = {
  queued: { key: "realtimeVoice.inputQueued", defaultValue: "Speech queued for agent" },
  sent: { key: "realtimeVoice.inputSent", defaultValue: "Speech sent to agent" },
  removed: { key: "realtimeVoice.inputRemoved", defaultValue: "Speech removed from queue" },
  unknown: { key: "realtimeVoice.inputUnknown", defaultValue: "Speech delivery uncertain" },
} as const;

export function RealtimeVoiceOverlay({
  isMuted,
  isSwitching,
  failure,
  lastInputStatus,
  isAgentRunning,
  isCancellingAgent,
  onToggleMute,
  onStop,
  onCancelAgent,
}: RealtimeVoiceOverlayProps) {
  const { t } = useTranslation();
  const { volume, isSpeaking } = useVoiceTelemetry();
  const muteButtonStyle = useMemo(
    () => [
      styles.actionButton,
      styles.muteButton,
      isMuted ? styles.muteButtonMuted : undefined,
      isSwitching ? styles.buttonDisabled : undefined,
    ],
    [isMuted, isSwitching],
  );
  const stopButtonStyle = useMemo(
    () => [styles.actionButton, styles.stopButton, isSwitching ? styles.buttonDisabled : undefined],
    [isSwitching],
  );
  const notListening = isMuted || (failure !== null && isVoiceFailureBlocking(failure));
  return (
    <View style={styles.container}>
      <View accessibilityLiveRegion="polite" style={styles.status}>
        <Text style={notListening ? styles.mutedLabel : styles.label}>
          {notListening ? t("realtimeVoice.notListening") : t("realtimeVoice.listening")}
        </Text>
        {failure && (
          <Text accessibilityRole="alert" style={styles.error}>
            {t(`realtimeVoice.failure.${failure}`)}
          </Text>
        )}
        {lastInputStatus && (
          <Text accessibilityLiveRegion="polite" style={styles.hint}>
            {t(inputStatusLabels[lastInputStatus].key, {
              defaultValue: inputStatusLabels[lastInputStatus].defaultValue,
            })}
          </Text>
        )}
      </View>
      <View style={styles.meterContainer}>
        <VolumeMeter
          volume={volume}
          isMuted={isMuted}
          isSpeaking={isSpeaking}
          orientation="horizontal"
        />
      </View>

      <View style={styles.actionsContainer}>
        {isAgentRunning && onCancelAgent && (
          <Pressable
            onPress={onCancelAgent}
            disabled={isCancellingAgent}
            accessibilityRole="button"
            accessibilityLabel={t("realtimeVoice.actions.interruptAgent", {
              defaultValue: "Interrupt agent",
            })}
            style={stopButtonStyle}
          >
            {isCancellingAgent ? (
              <VoiceSpinner size="small" uniProps={whiteSpinner} />
            ) : (
              <VoiceSquare uniProps={filledWhiteIcon} strokeWidth={2.5} />
            )}
          </Pressable>
        )}

        <Pressable
          onPress={onToggleMute}
          disabled={isSwitching}
          accessibilityRole="button"
          accessibilityLabel={
            isMuted ? t("realtimeVoice.actions.unmute") : t("realtimeVoice.actions.mute")
          }
          style={muteButtonStyle}
        >
          {isMuted ? (
            <VoiceMicOff uniProps={whiteIcon} strokeWidth={2.5} />
          ) : (
            <VoiceMic uniProps={muteIcon} strokeWidth={2.5} />
          )}
        </Pressable>

        <Pressable
          onPress={onStop}
          disabled={isSwitching}
          accessibilityRole="button"
          accessibilityLabel={t("realtimeVoice.actions.stop")}
          style={stopButtonStyle}
        >
          {isSwitching ? (
            <VoiceSpinner size="small" uniProps={whiteSpinner} />
          ) : (
            <VoicePhoneOff uniProps={whiteIcon} strokeWidth={2.5} />
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    height: FOOTER_HEIGHT,
    borderRadius: theme.borderRadius["2xl"],
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: OVERLAY_VERTICAL_PADDING,
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  status: {
    flex: 1,
    gap: theme.spacing[1],
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  mutedLabel: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
  meterContainer: {
    alignItems: "center",
    justifyContent: "center",
  },
  actionsContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actionButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  muteButton: {
    backgroundColor: theme.colors.surface0,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  muteButtonMuted: {
    backgroundColor: theme.colors.palette.red[600],
    borderColor: theme.colors.palette.red[800],
  },
  stopButton: {
    backgroundColor: theme.colors.palette.red[600],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.palette.red[800],
  },
  buttonDisabled: {
    opacity: 0.5,
  },
}));
