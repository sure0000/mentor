import { ConfigService } from "../../assets/lib/kookit-extra-browser.min";
import { DAY_BG, NIGHT_BG } from "../../constants/themeList";

// 界面皮肤是否为深色（夜间，或跟随系统且系统为深色）
export const isNightAppSkin = () => {
  const appSkin = ConfigService.getReaderConfig("appSkin");
  return (
    appSkin === "night" ||
    (appSkin === "system" && ConfigService.getReaderConfig("isOSNight") === "yes")
  );
};

// 实际生效的书页背景：未设置时随界面皮肤取日间 / 夜间默认色，
// 与阅读引擎在未设置文字色时按皮肤取色的逻辑保持一致
export const getReaderBackgroundColor = (): string =>
  ConfigService.getReaderConfig("backgroundColor") ||
  (isNightAppSkin() ? NIGHT_BG : DAY_BG);
