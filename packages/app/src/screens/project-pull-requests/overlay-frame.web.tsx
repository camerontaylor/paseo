import { useCallback, useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { View } from "react-native";
import { ActionScope } from "@/actions";
import { StyleSheet } from "react-native-unistyles";
import { getOverlayRoot, OverlayLayerProvider, useGlobalOverlayLayer } from "@/lib/overlay-root";
import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";

export function OverlayFrame({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const layer = useGlobalOverlayLayer("modal", true);
  const onKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return true;
    },
    [onClose],
  );
  const overlayHandle = useOverlayRegistration({
    active: true,
    layer,
    keys: ["Escape"],
    onKeyDown,
  });
  const frameStyle = useMemo(() => [styles.frame, { zIndex: layer }], [layer]);
  return createPortal(
    <OverlayLayerProvider layer={layer}>
      <View
        ref={overlayHandle.ref}
        role="dialog"
        aria-modal
        tabIndex={-1}
        style={frameStyle}
        testID="project-pr-overlay"
      >
        <ActionScope activation={overlayHandle.actionScope}>{children}</ActionScope>
      </View>
    </OverlayLayerProvider>,
    getOverlayRoot(),
  );
}
const styles = StyleSheet.create({
  // A bounded viewport lets the list shrink and scroll instead of sizing the overlay to its rows.
  frame: { position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "auto" },
});
