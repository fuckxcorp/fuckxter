export const languages = [
  { code: "zh-CN", name: "简体中文" },
  { code: "zh-Hant", name: "繁體中文" },
  { code: "ko", name: "한국어" },
  { code: "ja", name: "日本語" },
  { code: "vi-Hani", name: "㗂越（𡨸喃）" },
  { code: "en", name: "English" },
  { code: "es", name: "Español" },
] as const;

export type Language = (typeof languages)[number]["code"];

export const DEFAULT_LANGUAGE: Language = "zh-CN";
export const LANGUAGE_COOKIE = "fk_lang";

const LANGUAGE_CODES = new Set<string>(languages.map((item) => item.code));

export function isLanguage(
  value: string | null | undefined,
): value is Language {
  return Boolean(value && LANGUAGE_CODES.has(value));
}

export function matchDeviceLanguage(preferences: readonly string[]): Language {
  for (const preference of preferences) {
    const normalized = preference.trim().replace(/_/g, "-").toLowerCase();
    if (!normalized) continue;

    const exact = languages.find(
      (item) => item.code.toLowerCase() === normalized,
    );
    if (exact) return exact.code;

    const [base, ...parts] = normalized.split("-");
    if (base === "zh") {
      return parts.includes("hant") ||
        parts.includes("tw") ||
        parts.includes("hk") ||
        parts.includes("mo")
        ? "zh-Hant"
        : "zh-CN";
    }
    if (base === "vi") return "vi-Hani";

    const matched = languages.find(
      (item) => item.code.toLowerCase().split("-")[0] === base,
    );
    if (matched) return matched.code;
  }
  return "en";
}

export function parseAcceptLanguage(header: string | null): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((entry) => {
      const [rawTag, ...params] = entry.trim().split(";");
      const qParam = params.find((param) => param.trim().startsWith("q="));
      const weight = qParam ? Number.parseFloat(qParam.trim().slice(2)) : 1;
      return {
        tag: rawTag.trim(),
        weight: Number.isFinite(weight) ? weight : 0,
      };
    })
    .filter((entry) => entry.tag && entry.tag !== "*" && entry.weight > 0)
    .sort((left, right) => right.weight - left.weight)
    .map((entry) => entry.tag);
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return part.slice(index + 1).trim();
      }
    }
  }
  return null;
}

export function resolveRequestLanguage(request: Request): Language {
  const fromCookie = readCookie(request.headers.get("Cookie"), LANGUAGE_COOKIE);
  if (isLanguage(fromCookie)) return fromCookie;
  const accepted = parseAcceptLanguage(request.headers.get("Accept-Language"));
  if (accepted.length > 0) return matchDeviceLanguage(accepted);
  return DEFAULT_LANGUAGE;
}
