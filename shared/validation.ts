const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]{1,31}$/u;
export const MIN_BIRTHDAY = "1700-01-01";

export function normalizeUsername(value: string): string {
  return value.normalize("NFKC").trim();
}

export function usernameKey(value: string): string {
  return normalizeUsername(value).toLocaleLowerCase("und");
}

export function isValidUsername(value: string): boolean {
  return USERNAME_PATTERN.test(normalizeUsername(value));
}

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

export function isValidBirthday(value: string): boolean {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  const today = new Date().toISOString().slice(0, 10);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    value >= MIN_BIRTHDAY &&
    value <= today
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isStringArray(value: unknown, max?: number): value is string[] {
  return (
    Array.isArray(value) &&
    (max === undefined || value.length <= max) &&
    value.every((item) => typeof item === "string")
  );
}
