import { decodeCursorParts, encodeCursorParts } from "../../shared/cursor";
import { HttpError } from "./http";

export function encodeCursor(...parts: string[]): string {
  return encodeCursorParts(...parts);
}

export function decodeCursor(
  value: string,
  minLength = 2,
  maxLength = 2,
): string[] {
  const parsed = decodeCursorParts(value, minLength, maxLength);
  if (!parsed) {
    throw new HttpError(400, "INVALID_CURSOR", "翻页参数无效。");
  }
  return parsed;
}

export function decodePairCursor(value: string): [string, string] {
  const [first, second] = decodeCursor(value, 2, 2);
  return [first, second];
}
