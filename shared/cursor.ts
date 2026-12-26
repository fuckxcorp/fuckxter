export function encodeCursorParts(...parts: string[]): string {
  return btoa(JSON.stringify(parts))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decodeCursorParts(
  value: string,
  minLength = 2,
  maxLength = 4,
): string[] | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(
      atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "=")),
    ) as unknown;
    if (
      !Array.isArray(parsed) ||
      parsed.length < minLength ||
      parsed.length > maxLength ||
      parsed.some((part) => typeof part !== "string" || part.length === 0)
    ) {
      return null;
    }
    return parsed as string[];
  } catch {
    return null;
  }
}
