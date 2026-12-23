export const languages = [
  { code: "zh-CN", name: "简中" },
  { code: "zh-Hant", name: "繁中" },
  { code: "ko", name: "韩语" },
  { code: "ja", name: "日语" },
  { code: "vi-Hani", name: "越南语（喃字）" },
  { code: "en", name: "英语" },
  { code: "es", name: "西班牙语" },
] as const;

export type Language = (typeof languages)[number]["code"];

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
