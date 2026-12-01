import { useEffect, useState, type ReactNode } from "react";
import "./settingDialog.css";
import { useAppStore } from "../../../store/useAppStore";
import { useTranslation } from "react-i18next";
import GeneralSetting from "../../../containers/settings/generalSetting";
import SyncSetting from "../../../containers/settings/syncSetting";
import PluginSetting from "../../../containers/settings/pluginSetting";
import ReadingSetting from "../../../containers/settings/readingSetting";
import AppearanceSetting from "../../../containers/settings/appearanceSetting";
import AboutSetting from "../../../containers/settings/aboutSetting";
import DataSetting from "../../../containers/settings/dataSetting";
import AISetting from "../../../containers/settings/aiSetting";
import DictSetting from "../../../containers/settings/dictSetting";
import ShortcutSetting from "../../../containers/settings/shortcutSetting";
import { isElectron } from "react-device-detect";

interface SettingsSectionProps {
  title: string;
  children: ReactNode;
}

const SettingsSection = ({ title, children }: SettingsSectionProps) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details
      className="settings-section"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{t(title)}</summary>
      {open && children}
    </details>
  );
};

const pages = [
  {
    mode: "general",
    title: "General",
    icon: "icon-setting",
    content: (
      <>
        <GeneralSetting />
        <SettingsSection title="Reading">
          <ReadingSetting />
        </SettingsSection>
        <SettingsSection title="Appearance">
          <AppearanceSetting />
        </SettingsSection>
        <SettingsSection title="Shortcuts">
          <ShortcutSetting />
        </SettingsSection>
        <SettingsSection title="Data">
          <DataSetting />
        </SettingsSection>
      </>
    ),
  },
  {
    mode: "sync",
    title: "Account and sync",
    icon: "icon-sync",
    content: <SyncSetting />,
  },
  {
    mode: "ai",
    title: "AI service",
    icon: "icon-ai-assist",
    content: <AISetting />,
  },
  {
    mode: "plugins",
    title: "Plugins",
    icon: "icon-plugin",
    content: (
      <>
        {isElectron && (
          <SettingsSection title="Local dictionary">
            <DictSetting />
          </SettingsSection>
        )}
        <PluginSetting />
      </>
    ),
  },
  {
    mode: "about",
    title: "About",
    icon: "icon-detail",
    content: <AboutSetting />,
  },
];

const SettingDialog = () => {
  const { t } = useTranslation();
  const settingMode = useAppStore((s) => s.manager.settingMode);
  const handleSetting = useAppStore((s) => s.handleSetting);
  const handleFetchPlugins = useAppStore((s) => s.handleFetchPlugins);
  const handleFetchDataSourceList = useAppStore(
    (s) => s.handleFetchDataSourceList
  );
  const handleFetchDefaultSyncOption = useAppStore(
    (s) => s.handleFetchDefaultSyncOption
  );
  const handleSettingMode = useAppStore((s) => s.handleSettingMode);
  const currentPage =
    pages.find((page) => page.mode === settingMode) ?? pages[0];

  useEffect(() => {
    handleFetchPlugins();
    handleFetchDataSourceList();
    handleFetchDefaultSyncOption();
  }, []);

  return (
    <div className="setting-dialog-container">
      <nav className="setting-dialog-sidebar" aria-label={t("Setting")}>
        <div className="setting-dialog-sidebar-title">{t("Setting")}</div>
        {pages.map((page) => (
          <button
            type="button"
            key={page.mode}
            className={
              "setting-dialog-sidebar-item" + (page === currentPage ? " active" : "")
            }
            aria-current={page === currentPage ? "page" : undefined}
            onClick={() => handleSettingMode(page.mode)}
          >
            <span
              className={"setting-dialog-sidebar-icon " + page.icon}
              aria-hidden="true"
            />
            {t(page.title)}
          </button>
        ))}
      </nav>
      <div className="setting-dialog-main">
        <div className="setting-dialog-main-header">{t(currentPage.title)}</div>
        <div
          className="setting-close-container"
          onClick={() => {
            handleSetting(false);
            handleSettingMode("general");
          }}
        >
          <span className="icon-close setting-close"></span>
        </div>
        <div className="setting-dialog-info" key={currentPage.mode}>
          {currentPage.content}
        </div>
      </div>
    </div>
  );
};

export default SettingDialog;
