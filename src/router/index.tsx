import { Suspense, lazy, useEffect } from "react";
import { Route, Routes, HashRouter } from "react-router-dom";
import { changeLanguage } from "../i18n";
import { ConfigService } from "../assets/lib/kookit-extra-browser.min";
import _Redirect from "../pages/redirect";

// 按页面拆包：阅读器窗口无需加载书库 / 统计页（含 recharts）的代码，反之亦然
const Manager = lazy(() => import("../pages/manager"));
const Stats = lazy(() => import("../pages/stats"));
const HtmlReader = lazy(() => import("../pages/reader"));

const Router = () => {
  useEffect(() => {
    const lng = ConfigService.getReaderConfig("lang");

    if (lng) {
      //Compatile with 1.6.0 and older
      if (lng === "zh") {
        changeLanguage("zhCN");
      } else if (lng === "cht") {
        changeLanguage("zhTW");
      } else {
        changeLanguage(lng);
      }
    } else {
      const setDefaultLanguage = (language: string) => {
        changeLanguage(language);
        ConfigService.setReaderConfig("lang", language, false);
      };
      if (navigator.language === "zh-CN" || navigator.language === "zh-SG") {
        setDefaultLanguage("zhCN");
      } else if (
        navigator.language === "zh-TW" ||
        navigator.language === "zh-HK"
      ) {
        setDefaultLanguage("zhTW");
      } else if (navigator.language === "zh-MO") {
        setDefaultLanguage("zhMO");
      } else if (navigator.language.startsWith("ro")) {
        setDefaultLanguage("ro");
      } else if (navigator.language.startsWith("ru")) {
        setDefaultLanguage("ru");
      } else if (navigator.language.startsWith("ja")) {
        setDefaultLanguage("ja");
      } else if (navigator.language.startsWith("ta")) {
        setDefaultLanguage("ta");
      } else if (navigator.language.startsWith("uk")) {
        setDefaultLanguage("uk");
      } else if (navigator.language.startsWith("sl")) {
        setDefaultLanguage("sl");
      } else if (navigator.language.startsWith("bo")) {
        setDefaultLanguage("bo");
      } else if (navigator.language.startsWith("hy")) {
        setDefaultLanguage("hy");
      } else if (navigator.language.startsWith("el")) {
        setDefaultLanguage("el");
      } else if (navigator.language.startsWith("hu")) {
        setDefaultLanguage("hu");
      } else if (navigator.language.startsWith("hi")) {
        setDefaultLanguage("hi");
      } else if (navigator.language.startsWith("id")) {
        setDefaultLanguage("id");
      } else if (navigator.language.startsWith("bg")) {
        setDefaultLanguage("bg");
      } else if (navigator.language.startsWith("it")) {
        setDefaultLanguage("it");
      } else if (navigator.language.startsWith("nl")) {
        setDefaultLanguage("nl");
      } else if (navigator.language.startsWith("bn")) {
        setDefaultLanguage("bn");
      } else if (navigator.language.startsWith("tl")) {
        setDefaultLanguage("tl");
      } else if (navigator.language.startsWith("sv")) {
        setDefaultLanguage("sv");
      } else if (navigator.language.startsWith("ga")) {
        setDefaultLanguage("ga");
      } else if (navigator.language.startsWith("th")) {
        setDefaultLanguage("th");
      } else if (navigator.language.startsWith("tr")) {
        setDefaultLanguage("tr");
      } else if (navigator.language.startsWith("ar")) {
        setDefaultLanguage("ar");
      } else if (navigator.language.startsWith("fr")) {
        setDefaultLanguage("fr");
      } else if (navigator.language.startsWith("es")) {
        setDefaultLanguage("es");
      } else if (navigator.language.startsWith("pt")) {
        setDefaultLanguage("ptBR");
      } else if (navigator.language.startsWith("fa")) {
        setDefaultLanguage("fa");
      } else if (navigator.language.startsWith("cs")) {
        setDefaultLanguage("cs");
      } else if (navigator.language.startsWith("de")) {
        setDefaultLanguage("de");
      } else if (navigator.language.startsWith("pl")) {
        setDefaultLanguage("pl");
      } else if (navigator.language.startsWith("am")) {
        setDefaultLanguage("am");
      } else if (navigator.language.startsWith("da")) {
        setDefaultLanguage("da");
      } else if (navigator.language.startsWith("fi")) {
        setDefaultLanguage("fi");
      } else if (navigator.language.startsWith("ie")) {
        setDefaultLanguage("ie");
      } else if (navigator.language.startsWith("vi")) {
        setDefaultLanguage("vi");
      } else {
        setDefaultLanguage("en");
      }
    }
  }, []);
  return (
    <HashRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route element={<Manager />} path="/manager/*" />
          <Route element={<Stats />} path="/stats" />
          <Route element={<HtmlReader />} path="/epub/*" />
          <Route element={<HtmlReader />} path="/mobi/*" />
          <Route element={<HtmlReader />} path="/cbr/*" />
          <Route element={<HtmlReader />} path="/cbt/*" />
          <Route element={<HtmlReader />} path="/cbz/*" />
          <Route element={<HtmlReader />} path="/cb7/*" />
          <Route element={<HtmlReader />} path="/pptx/*" />
          <Route element={<HtmlReader />} path="/ppt/*" />
          <Route element={<HtmlReader />} path="/xps/*" />
          <Route element={<HtmlReader />} path="/oxps/*" />
          <Route element={<HtmlReader />} path="/djvu/*" />
          <Route element={<HtmlReader />} path="/djv/*" />
          <Route element={<HtmlReader />} path="/ofd/*" />
          <Route element={<HtmlReader />} path="/azw3/*" />
          <Route element={<HtmlReader />} path="/azw/*" />
          <Route element={<HtmlReader />} path="/txt/*" />
          <Route element={<HtmlReader />} path="/docx/*" />
          <Route element={<HtmlReader />} path="/doc/*" />
          <Route element={<HtmlReader />} path="/rtf/*" />
          <Route element={<HtmlReader />} path="/md/*" />
          <Route element={<HtmlReader />} path="/fb2/*" />
          <Route element={<HtmlReader />} path="/chm/*" />
          <Route element={<HtmlReader />} path="/html/*" />
          <Route element={<HtmlReader />} path="/htm/*" />
          <Route element={<HtmlReader />} path="/xml/*" />
          <Route element={<HtmlReader />} path="/xhtml/*" />
          <Route element={<HtmlReader />} path="/mhtml/*" />
          <Route element={<HtmlReader />} path="/href/*" />
          <Route element={<HtmlReader />} path="/pdf/*" />
          <Route element={<_Redirect />} path="/" />
        </Routes>
      </Suspense>
    </HashRouter>
  );
};

export default Router;
