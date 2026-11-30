import { useLatest } from "../../../utils/hooks/useLatest";
import { useTranslation } from "react-i18next";
import React, { useEffect, useReducer, useRef, useState } from "react";
import "./popupTrans.css";
import { ConfigService } from "../../../assets/lib/kookit-extra-browser.min";
import axios from "axios";
import { Trans } from "react-i18next";
import toast from "react-hot-toast";
import { getDefaultTransTarget, openExternalUrl } from "../../../utils/common";
import { getTransStream } from "../../../utils/request/reader";
import { getPrompt, isAiAvailable } from "../../../utils/aiReading/aiGateway";
import { fillPrompt, sourceLangText } from "../../../utils/aiReading/prompts";
import { chatStream } from "../../../utils/request/common";
import { getIframeDoc } from "../../../utils/reader/docUtil";
import { getBuiltinTranslation } from "../../../utils/plugins/rendererRegistry";
import type { PluginConfig } from "../../../utils/plugins/types";
import {
  executeCustomTranslation,
  isCustomRendererPlugin,
} from "../../../utils/plugins/customPlugin";
import { useAppStore } from "../../../store/useAppStore";
import { makeTransKey, popupTransCache } from "./transCache";

export interface PopupTransProps {
  isDockedRight: boolean;
}

export interface PopupTransState {
  translatedText: string;
  transService: string;
  isAddNew: boolean;
  isFinishOutput: boolean;
  isAiWaiting: boolean;
  originalText: string;
}

const PopupTrans = (props: PopupTransProps) => {
  const originalText = useAppStore((s) => s.reader.originalText);
  const plugins = useAppStore((s) => s.manager.plugins);
  const currentBook = useAppStore((s) => s.book.currentBook);
  const handleOpenMenu = useAppStore((s) => s.handleOpenMenu);
  const handleMenuMode = useAppStore((s) => s.handleMenuMode);
  const handleSetting = useAppStore((s) => s.handleSetting);
  const handleSettingMode = useAppStore((s) => s.handleSettingMode);
  const handlePluginSettingTab = useAppStore((s) => s.handlePluginSettingTab);
  const { t } = useTranslation();
  const [state, setState] = useState<PopupTransState>({
    translatedText: "",
    originalText: "",
    transService: ConfigService.getReaderConfig("transService") || "",
    isAddNew: false,
    isFinishOutput: false,
    isAiWaiting: false,
  });
  const [, forceUpdate] = useReducer((x: number) => x + 1, 0);

  const textAccumulator = useRef<string>("");
  const updateInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  // 每次翻译递增；旧请求的回调据此丢弃，避免换了原文后两路流式结果混在一起
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  /** 开始新一次翻译：中止上一次仍在进行的 AI 请求 */
  const beginRequest = () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const id = ++requestIdRef.current;
    if (updateInterval.current) {
      clearInterval(updateInterval.current);
      updateInterval.current = null;
    }
    textAccumulator.current = "";
    return {
      signal: controller.signal,
      isCurrent: () => id === requestIdRef.current,
    };
  };

  /** 流式片段：首个片段立即显示，之后交给定时器按 150ms 合并刷新 */
  const appendChunk = (chunk: string) => {
    const isFirst = !textAccumulator.current;
    textAccumulator.current += chunk;
    if (isFirst) {
      const text = textAccumulator.current;
      setState((prev) => ({ ...prev, translatedText: text, isAiWaiting: false }));
    }
  };

  /** AI 译文命中缓存时直接显示 */
  const showCached = (key: string) => {
    const cached = popupTransCache.get(key);
    if (cached === undefined) return false;
    setState((prev) => ({
      ...prev,
      translatedText: cached,
      isFinishOutput: true,
      isAiWaiting: false,
    }));
    return true;
  };

  const startUpdateInterval = () => {
    if (updateInterval.current) {
      clearInterval(updateInterval.current);
    }
    updateInterval.current = setInterval(() => {
      const text = textAccumulator.current;
      if (text) {
        setState((prev) => ({
          ...prev,
          translatedText: text,
        }));
      }
    }, 150);
  };

  const stopUpdateInterval = () => {
    if (updateInterval.current) {
      clearInterval(updateInterval.current);
      updateInterval.current = null;
    }
    const finalText = textAccumulator.current;
    if (finalText) {
      setState((prev) => ({
        ...prev,
        translatedText: finalText,
      }));
    }
  };

  const handleTrans = async (text: string) => {
    const request = beginRequest();
    setState((prev) => ({ ...prev, translatedText: "", isFinishOutput: false }));
    if (
      ConfigService.getReaderConfig("transService") &&
      ConfigService.getReaderConfig("transService") !==
        "official-ai-trans-plugin" &&
      ConfigService.getReaderConfig("transService") !== "custom-ai-trans-plugin"
    ) {
      let plugin = plugins.find(
        (item) => item.key === ConfigService.getReaderConfig("transService")
      );
      if (!plugin) {
        return;
      }
      const builtinTranslate = getBuiltinTranslation(plugin.key);
      const translate = builtinTranslate
        ? builtinTranslate
        : isCustomRendererPlugin(plugin)
          ? executeCustomTranslation(plugin)
          : undefined;
      if (!translate) return;
      translate(
        text,
        ConfigService.getReaderConfig("transSource") || "",
        ConfigService.getReaderConfig("transTarget") ||
          getDefaultTransTarget(plugin.langList),
        axios,
        plugin.config as PluginConfig
      )
        .then((res: string) => {
          if (!request.isCurrent()) return;
          if (res.startsWith("https://")) {
            openExternalUrl(res, true, "trans");
            let docs = getIframeDoc(currentBook);
            for (let i = 0; i < docs.length; i++) {
              let doc = docs[i];
              if (!doc) continue;
              doc.getSelection()?.empty();
            }
          } else {
            setState((prev) => ({
              ...prev,
              translatedText: res,
            }));
          }
        })
        .catch((err) => {
          if (!request.isCurrent()) return;
          toast.error(
            t("Translation failed") +
              ": " +
              (err instanceof Error ? err.message : String(err))
          );
          console.error(err);
        });
    } else if (
      ConfigService.getReaderConfig("transService") === "custom-ai-trans-plugin"
    ) {
      setState((prev) => ({
        ...prev,
        transService: "custom-ai-trans-plugin",
        isAddNew: false,
      }));
      let plugin = plugins.find(
        (item) => item.key === "custom-ai-trans-plugin"
      );
      if (!plugin) {
        return;
      }
      let targetLang =
        ConfigService.getReaderConfig("transTarget") ||
        getDefaultTransTarget(plugin.langList);
      if (targetLang === "Traditional Chinese") {
        targetLang = "繁体中文";
      }
      const systemPrompt = fillPrompt(getPrompt("aiTranslate"), {
        from: sourceLangText(ConfigService.getReaderConfig("transSource")),
        to: targetLang,
        text,
      });
      let config: any = plugin.config || {};
      const cacheKey = makeTransKey(
        "custom-ai-trans-plugin:" + (config.modelId || ""),
        ConfigService.getReaderConfig("transSource") || "",
        targetLang,
        text
      );
      if (showCached(cacheKey)) return;
      setState((prev) => ({ ...prev, isAiWaiting: true }));
      startUpdateInterval();
      let failed = false;
      try {
        await chatStream(
          config.endpoint,
          config.providerId,
          config.apiKey,
          config.modelId,
          systemPrompt,
          [],
          (result) => {
            if (!request.isCurrent() || !result || result.done) return;
            if (result.text) appendChunk(result.text);
          },
          request.signal
        );
      } catch (error) {
        failed = true;
        console.error(error);
      }
      if (!request.isCurrent()) return;
      stopUpdateInterval();
      if (!failed && !request.signal.aborted && textAccumulator.current.trim()) {
        popupTransCache.set(cacheKey, textAccumulator.current);
      }
      textAccumulator.current = "";
      setState((prev) => ({
        ...prev,
        isFinishOutput: true,
        isAiWaiting: false,
      }));
    } else if (isAiAvailable("translate")) {
      setState((prev) => ({
        ...prev,
        transService: "official-ai-trans-plugin",
        isAddNew: false,
      }));
      let plugin = plugins.find(
        (item) => item.key === "official-ai-trans-plugin"
      );
      if (!plugin) {
        return;
      }
      let targetLang =
        ConfigService.getReaderConfig("transTarget") ||
        getDefaultTransTarget(plugin.langList);
      if (targetLang === "Traditional Chinese") {
        targetLang = "繁体中文";
      }
      const from = ConfigService.getReaderConfig("transSource") || "Automatic";
      const to =
        ConfigService.getReaderConfig("transTarget") ||
        getDefaultTransTarget(plugin.langList);
      const cacheKey = makeTransKey(
        "official-ai-trans-plugin:" +
          (ConfigService.getReaderConfig("aiTranslateModel") || ""),
        from,
        to,
        text
      );
      if (showCached(cacheKey)) return;
      startUpdateInterval();
      const res = await getTransStream(
        text,
        from,
        to,
        (result) => {
          if (!request.isCurrent() || !result || result.done) return;
          if (result.text) appendChunk(result.text);
        },
        request.signal
      );
      if (!request.isCurrent()) return;
      stopUpdateInterval();
      if (!res.failed && !request.signal.aborted && textAccumulator.current.trim()) {
        popupTransCache.set(cacheKey, textAccumulator.current);
      }
      textAccumulator.current = "";
      setState((prev) => ({ ...prev, isFinishOutput: true }));
    }
  };

  // 让回调始终调用最新一次渲染的 handleTrans
  const handleTransRef = useLatest(handleTrans);

  // componentDidMount: 初始化翻译服务并发起首次翻译
  useEffect(() => {
    const nextOriginalText = originalText.replace(/(\r\n|\n|\r)/gm, "");
    setState((prev) => ({ ...prev, originalText: nextOriginalText }));
    (async () => {
      if (!state.transService) {
        let pluginList = plugins.filter(
          (item) =>
            item.type === "translation" && !item.key.startsWith("official-ai-")
        );
        if (pluginList.length > 0) {
          setState((prev) => ({ ...prev, transService: pluginList[0].key }));
          ConfigService.setReaderConfig("transService", pluginList[0].key);
        } else if (isAiAvailable("translate")) {
          setState((prev) => ({
            ...prev,
            transService: "official-ai-trans-plugin",
            isAddNew: false,
          }));
          ConfigService.setReaderConfig(
            "transService",
            "official-ai-trans-plugin"
          );
        } else {
          setState((prev) => ({ ...prev, isAddNew: true }));
        }
      }

      handleTransRef.current(nextOriginalText);
    })();
    return () => {
      // 弹窗关闭：作废并中止仍在进行的请求
      requestIdRef.current++;
      abortRef.current?.abort();
      if (updateInterval.current) {
        clearInterval(updateInterval.current);
        updateInterval.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // UNSAFE_componentWillReceiveProps: originalText 变化时重新翻译
  const prevOriginalTextRef = useRef(originalText);
  useEffect(() => {
    const prevOriginalText = prevOriginalTextRef.current;
    prevOriginalTextRef.current = originalText;
    if (originalText !== prevOriginalText) {
      let nextOriginalText = originalText.replace(/(\r\n|\n|\r)/gm, "");
      setState((prev) => ({
        ...prev,
        originalText: nextOriginalText,
        translatedText: "",
      }));
      handleTransRef.current(nextOriginalText);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [originalText]);

  const handleChangeService = (target: string) => {
    if (target === "official-ai-trans-plugin" && !isAiAvailable("translate")) {
      toast(t("No AI service configured. Please add one in Settings > AI service"));
      handleSetting(true);
      handleSettingMode("ai");
      return;
    }
    setState((prev) => ({ ...prev, transService: target }));
    ConfigService.setReaderConfig("transService", target);
    let plugin = plugins.find((item) => item.key === target);
    if (!plugin) {
      return;
    }
    let autoValue = plugin.autoValue;
    ConfigService.setReaderConfig(
      "transTarget",
      getDefaultTransTarget(plugin?.langList)
    );
    ConfigService.setReaderConfig("transSource", autoValue);
    handleTrans(originalText.replace(/(\r\n|\n|\r)/gm, ""));
  };

  const currentPlugin = plugins.find((item) => item.key === state.transService);
  const renderLangOptions = () => {
    const langList = currentPlugin?.langList;
    if (!langList) return null;
    // 与原实现一致：选项值取 key，显示取 value（数组形式的语言表显示其本地名）
    return Object.entries(langList).map(([code, label]) => (
      <option value={code} key={code} className="add-dialog-shelf-list-option">
        {t(typeof label === "string" ? label : label.nativeLang)}
      </option>
    ));
  };

  const renderNoteEditor = () => {
    return (
      <div className="trans-container">
        <div className="trans-service-selector-container">
          <div
            className="trans-service-selector-inactive"
            onClick={() => {
              handleOpenMenu(false);
              handleMenuMode("");
              handlePluginSettingTab("translation");
              handleSetting(true);
              handleSettingMode("plugins");
            }}
          >
            <span className="icon-add trans-add-icon"></span>
            <Trans>Add</Trans>
          </div>
          {plugins
            .filter((item) => item.type === "translation")
            .map((item) => {
              return (
                <div
                  key={item.key}
                  className={
                    state.transService === item.key
                      ? "trans-service-selector"
                      : "trans-service-selector-inactive"
                  }
                  onClick={() => {
                    setState((prev) => ({ ...prev, isAddNew: false }));
                    handleChangeService(item.key);
                  }}
                >
                  <span className={`icon-${item.icon} trans-icon`}></span>
                  {t(item.displayName)}
                </div>
              );
            })}
        </div>
        {state.isAddNew && (
          <div
            style={{
              marginTop: "50px",
              textAlign: "center",
              fontSize: "17px",
              color: "var(--brand)",
            }}
          >
            <span
              style={{
                textDecoration: "underline",
                cursor: "pointer",
                textAlign: "center",
              }}
              onClick={() => {
                handleOpenMenu(false);
                handleMenuMode("");
                handlePluginSettingTab("translation");
                handleSetting(true);
                handleSettingMode("plugins");
              }}
            >
              <Trans>Add new plugin</Trans>
            </span>
          </div>
        )}
        {!state.isAddNew && (
          <div className="trans-body">
            <div className="trans-lang-bar">
              <select
                className="trans-lang-select"
                value={ConfigService.getReaderConfig("transSource")}
                onChange={(event: React.ChangeEvent<HTMLSelectElement>) => {
                  ConfigService.setReaderConfig(
                    "transSource",
                    event.target.value
                  );
                  handleTrans(originalText.replace(/(\r\n|\n|\r)/gm, ""));
                  forceUpdate();
                }}
              >
                {renderLangOptions()}
              </select>
              <span className="trans-lang-arrow">→</span>
              <select
                className="trans-lang-select"
                value={
                  ConfigService.getReaderConfig("transTarget") ||
                  getDefaultTransTarget(currentPlugin?.langList)
                }
                onChange={(event: React.ChangeEvent<HTMLSelectElement>) => {
                  ConfigService.setReaderConfig(
                    "transTarget",
                    event.target.value
                  );
                  handleTrans(originalText.replace(/(\r\n|\n|\r)/gm, ""));
                  forceUpdate();
                }}
              >
                {renderLangOptions()}
              </select>
              <span
                className={
                  "trans-copy-button" +
                  (state.translatedText ? "" : " trans-copy-disabled")
                }
                title={t("Copy")}
                onClick={() => {
                  if (!state.translatedText) return;
                  navigator.clipboard
                    ?.writeText(state.translatedText)
                    .then(() => toast.success(t("Copied")))
                    .catch(() => {});
                }}
              >
                <span className="icon-copy-line"></span>
              </span>
            </div>
            <div className="trans-scroll">
              <div className="trans-result">
                {state.isAiWaiting && !state.translatedText ? (
                  <div className="dict-ai-answer-waiting">
                    <span className="icon-loading popup-assistant-loading"></span>
                    <span>{t("Thinking, please wait...")}</span>
                  </div>
                ) : state.translatedText ? (
                  state.translatedText
                ) : (
                  <span className="trans-result-placeholder">
                    <span className="icon-loading popup-assistant-loading"></span>
                  </span>
                )}
              </div>
              <div className="trans-source">{state.originalText}</div>
              {state.transService.includes("ai-trans") &&
                state.isFinishOutput && (
                  <p className="trans-ai-tag">{t("Generated with AI")}</p>
                )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return renderNoteEditor();
};
export default PopupTrans;
