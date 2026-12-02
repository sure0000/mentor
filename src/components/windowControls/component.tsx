import { useEffect, useState } from "react";
import "./windowControls.css";

export interface WindowControlsProps {
  t: (key: string) => string;
  isMacOS?: boolean;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
}

export interface ReaderWindowState {
  isMaximized: boolean;
  isFullScreen: boolean;
}

declare var window: any;

const WindowControls = (props: WindowControlsProps) => {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api) return;
    api
      .invoke("reader-window-get-state", "ping")
      .then((state: ReaderWindowState | null) => {
        if (!state) return;
        setIsMaximized(!!state.isMaximized);
      })
      .catch(() => undefined);
    const unsubscribe = api.on(
      "reader-window-state",
      (state: ReaderWindowState) => {
        setIsMaximized(!!state.isMaximized);
      }
    );
    return () => {
      unsubscribe?.();
    };
  }, []);

  const handleMinimize = () => {
    window.electronAPI.invoke("reader-window-minimize", "ping");
  };

  const handleToggleMaximize = () => {
    window.electronAPI
      .invoke("reader-window-toggle-maximize", "ping")
      .then((nextIsMaximized: boolean | null) => {
        if (typeof nextIsMaximized === "boolean") {
          setIsMaximized(nextIsMaximized);
        }
      })
      .catch(() => undefined);
  };

  const handleClose = () => {
    window.electronAPI.invoke("reader-window-close", "ping");
  };

  const { t, isMacOS, isFullscreen } = props;
  const sizeLabel = t(isMacOS ? (isFullscreen ? "Exit full screen" : "Full screen") : (isMaximized ? "Restore" : "Maximize"));
  const minimizeButton = (
    <button
      type="button"
      className="reader-window-control"
      style={isFullscreen ? { visibility: "hidden" } : undefined}
      aria-label={t("Minimize")}
      data-tooltip-id="my-tooltip"
      data-tooltip-content={t("Minimize")}
      onClick={handleMinimize}
    >
      <span className="reader-window-control-icon reader-window-control-minimize" />
    </button>
  );
  const maximizeButton = (
    <button
      type="button"
      className="reader-window-control"
      aria-label={sizeLabel}
      data-tooltip-id="my-tooltip"
      data-tooltip-content={sizeLabel}
      onClick={isMacOS ? props.toggleFullscreen : handleToggleMaximize}
    >
      <span
        className={`reader-window-control-icon ${
          (isMacOS ? isFullscreen : isMaximized)
            ? "reader-window-control-restore"
            : "reader-window-control-maximize"
        }`}
      />
    </button>
  );
  const closeButton = (
    <button
      type="button"
      className="reader-window-control reader-window-control-close"
      aria-label={t("Close")}
      data-tooltip-id="my-tooltip"
      data-tooltip-content={t("Close")}
      onClick={handleClose}
    >
      <span className="reader-window-control-icon reader-window-control-close-icon" />
    </button>
  );
  return (
    <div className="reader-window-controls">
      {isMacOS && closeButton}
      {minimizeButton}
      {(isMacOS || !isFullscreen) && maximizeButton}
      {!isMacOS && closeButton}
    </div>
  );
};

export default WindowControls;
