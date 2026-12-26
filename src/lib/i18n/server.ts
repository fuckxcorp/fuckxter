import en from "./locales/en.json";
import es from "./locales/es.json";
import ja from "./locales/ja.json";
import ko from "./locales/ko.json";
import viHani from "./locales/vi-Hani.json";
import zhHant from "./locales/zh-Hant.json";
import {
  compileCatalog,
  translateHtmlDocument,
  translateWithCatalog,
  type CompiledCatalog,
} from "./catalog";
import { languages, type Language } from "./locales";

const RAW_CATALOGS: Partial<Record<Language, Record<string, string>>> = {
  en,
  es,
  ja,
  ko,
  "vi-Hani": viHani,
  "zh-Hant": zhHant,
};

const COMPILED_CACHE = new Map<Language, CompiledCatalog>();

function getCompiled(language: Language): CompiledCatalog | null {
  if (language === "zh-CN") return null;
  const cached = COMPILED_CACHE.get(language);
  if (cached) return cached;
  const raw = RAW_CATALOGS[language];
  if (!raw) return null;
  const compiled = compileCatalog(raw);
  COMPILED_CACHE.set(language, compiled);
  return compiled;
}

export function getLocaleStaticPaths() {
  return languages.map((language) => ({
    params: { locale: language.code },
    props: { locale: language.code as Language },
  }));
}

export function translateForLocale(language: Language, source: string): string {
  return translateWithCatalog(getCompiled(language), source);
}

export function translateHtmlForLocale(
  html: string,
  language: Language,
): string {
  const compiled = getCompiled(language);
  if (!compiled) return html;
  return translateHtmlDocument(html, compiled);
}
