import {
  isValidUsername,
  normalizeUsername,
  usernameKey,
} from "../../shared/validation";
import { HttpError } from "../shared/http";

export { normalizeUsername, usernameKey };

export function validateUsername(value: string): {
  handle: string;
  handleKey: string;
} {
  const handle = normalizeUsername(value);
  if (!isValidUsername(handle)) {
    throw new HttpError(
      400,
      "INVALID_USERNAME",
      "用户名需为 2-32 个 Unicode 字母、数字、组合符号、下划线或连字符。",
    );
  }
  return { handle, handleKey: usernameKey(handle) };
}
