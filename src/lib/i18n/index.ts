import {
  compileCatalog,
  translateWithCatalog,
  type CompiledCatalog,
} from "./catalog";
import {
  DEFAULT_LANGUAGE,
  isLanguage,
  LANGUAGE_COOKIE,
  languages,
  matchDeviceLanguage,
  readCookie,
  type Language,
} from "./locales";

export { languages, type Language } from "./locales";

const compiledCatalogs = new Map<Language, CompiledCatalog>();
const catalogRequests = new Map<Language, Promise<void>>();

const loaders: Partial<
  Record<Language, () => Promise<{ default: Record<string, string> }>>
> = {
  en: () => import("./locales/en.json"),
  ja: () => import("./locales/ja.json"),
  ko: () => import("./locales/ko.json"),
  es: () => import("./locales/es.json"),
  "zh-Hant": () => import("./locales/zh-Hant.json"),
  "vi-Hani": () => import("./locales/vi-Hani.json"),
};

const nomChars = new Set(
  [...languages.find((item) => item.code === "vi-Hani")!.name].filter((char) =>
    /\p{Script=Han}/u.test(char),
  ),
);

function loadCatalog(language: Language): Promise<void> {
  if (language === "zh-CN" || compiledCatalogs.has(language)) {
    return Promise.resolve();
  }
  const pending = catalogRequests.get(language);
  if (pending) return pending;
  const loader = loaders[language];
  if (!loader) return Promise.resolve();
  const request = loader()
    .then(({ default: strings }) => {
      compiledCatalogs.set(language, compileCatalog(strings));
      if (language === "vi-Hani") {
        for (const char of Object.values(strings).join("")) {
          if (/\p{Script=Han}/u.test(char)) nomChars.add(char);
        }
      }
    })
    .finally(() => catalogRequests.delete(language));
  catalogRequests.set(language, request);
  return request;
}

export function getLanguage(): Language {
  if (typeof document !== "undefined") {
    const htmlLang = document.documentElement.lang;
    if (isLanguage(htmlLang)) return htmlLang;
    const fromCookie = readCookie(document.cookie, LANGUAGE_COOKIE);
    if (isLanguage(fromCookie)) return fromCookie;
  }
  try {
    const stored = localStorage.getItem("fk-language");
    if (isLanguage(stored)) return stored;
  } catch {}
  try {
    const preferences =
      navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language];
    return matchDeviceLanguage(preferences);
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

export function getLocale(): string {
  const language = getLanguage();
  return language === "vi-Hani" ? "vi-VN" : language;
}

export function i18nReady(): Promise<void> {
  return loadCatalog(getLanguage());
}

/** 显式翻译接口：供动态 DOM 渲染与交互提示使用，无 MutationObserver 开销。 */
export function t(source: string): string {
  const language = getLanguage();
  if (language === "zh-CN") return source;
  return translateWithCatalog(compiledCatalogs.get(language), source);
}

export function confirmTranslated(message: string): boolean {
  return window.confirm(t(message));
}

function writeLanguageCookie(language: Language): void {
  if (typeof document === "undefined") return;
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${LANGUAGE_COOKIE}=${encodeURIComponent(language)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

const glyphs = new Map<string, boolean>();
const missingGlyphPixels = new Map<string, Uint8ClampedArray>();
const canvas =
  typeof document === "undefined" ? null : document.createElement("canvas");
if (canvas) {
  canvas.width = 64;
  canvas.height = 64;
}
const context = canvas?.getContext("2d", { willReadFrequently: true });

function hasGlyph(char: string, font: string): boolean {
  const key = font + char;
  const known = glyphs.get(key);
  if (known !== undefined) return known;
  if (!context) return true;
  context.font = "32px " + font;
  const pixels = (value: string) => {
    context.clearRect(0, 0, 64, 64);
    context.fillText(value, 4, 48);
    return context.getImageData(0, 0, 64, 64).data;
  };
  let missing = missingGlyphPixels.get(font);
  if (!missing) {
    missing = pixels("\u{10ffff}");
    missingGlyphPixels.set(font, missing);
  }
  const actual = pixels(char);
  const exists = actual.some((value, index) => value !== missing[index]);
  glyphs.set(key, exists);
  return exists;
}

function paintNomElement(wrapper: HTMLElement, text: string): void {
  const font = getComputedStyle(wrapper).fontFamily;
  const children: (Node | string)[] = [];
  let plain = "";
  const flush = () => {
    if (plain) {
      children.push(plain);
      plain = "";
    }
  };
  for (const part of text.split(/(@[^\s·，:：)）…。?!？!]+)/gu)) {
    if (part.startsWith("@")) {
      plain += part;
      continue;
    }
    for (const char of part) {
      if (nomChars.has(char) && !hasGlyph(char, font)) {
        flush();
        const glyph = document.createElement("span");
        glyph.className = "nom-glyph";
        glyph.setAttribute("aria-label", char);
        glyph.style.setProperty(
          "--nom-image",
          `url(/nom-glyphs/${char.codePointAt(0)!.toString(16)}.svg)`,
        );
        const span = document.createElement("span");
        span.textContent = char;
        glyph.append(span);
        children.push(glyph);
      } else {
        plain += char;
      }
    }
  }
  flush();
  wrapper.replaceChildren(...children);
}

function paintLanguageLabels(): void {
  for (const label of document.querySelectorAll<HTMLElement>(
    "[data-language-label]",
  )) {
    // 語言選項統一使用各自本語言原文顯示，不隨當前介面語言改寫
    const nativeName = label.dataset.languageLabel ?? "";
    if ([...nativeName].some((char) => nomChars.has(char))) {
      paintNomElement(label, nativeName);
    } else {
      label.textContent = nativeName;
    }
  }
}

let nomPaintScheduled = false;

function scheduleLanguageLabelPaint(): void {
  if (nomPaintScheduled) return;
  nomPaintScheduled = true;
  const run = () => {
    nomPaintScheduled = false;
    paintLanguageLabels();
  };
  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    window.requestIdleCallback(run, { timeout: 300 });
  } else {
    setTimeout(run, 80);
  }
}

function syncLanguageState(): void {
  const language = getLanguage();
  document.documentElement.lang = language;
  for (const item of document.querySelectorAll<HTMLElement>(
    "[data-language-choice]",
  )) {
    item.setAttribute(
      "aria-checked",
      String(item.dataset.languageChoice === language),
    );
  }
  scheduleLanguageLabelPaint();
}

export function setLanguage(language: Language): void {
  if (!isLanguage(language)) return;
  const current = getLanguage();
  try {
    localStorage.setItem("fk-language", language);
  } catch {}
  writeLanguageCookie(language);

  if (language === current) {
    syncLanguageState();
    return;
  }
  // 切换语言后直接刷新当前路由，由边缘 Worker 返回目标语言的预构建静态 HTML（零闪烁）
  location.reload();
}

let mounted = false;

export function installI18n(): void {
  if (mounted) return;
  mounted = true;

  // 兼容旧版只存在 localStorage 的语言偏好：首次自动同步到 fk_lang Cookie
  try {
    const stored = localStorage.getItem("fk-language");
    const cookieLang = readCookie(document.cookie, LANGUAGE_COOKIE);
    if (isLanguage(stored) && !isLanguage(cookieLang)) {
      writeLanguageCookie(stored);
      if (stored !== getLanguage()) {
        location.reload();
        return;
      }
    }
  } catch {}

  const boot = () => {
    const language = getLanguage();
    void loadCatalog(language)
      .then(() => {
        syncLanguageState();
        document.dispatchEvent(new Event("fuckxter:language-change"));
        if (language === "vi-Hani") {
          void document.fonts
            .load('16px "FuckXter Nôm"')
            .then(() => {
              glyphs.clear();
              paintLanguageLabels();
            })
            .catch(() => {});
        }
      })
      .catch((error: unknown) => console.error("Language load failed", error));
  };

  boot();
  document.addEventListener("astro:page-load", boot);
  window.addEventListener("storage", (event) => {
    if (event.key === "fk-language" && isLanguage(event.newValue)) {
      writeLanguageCookie(event.newValue);
      if (event.newValue !== getLanguage()) location.reload();
    }
  });
}
