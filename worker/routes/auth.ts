import { loginOrRegister } from "../accounts/accounts";
import {
  confirmPasswordReset,
  requestPasswordReset,
} from "../accounts/password-reset";
import {
  accountFromRow,
  clearSessionCookie,
  createSession,
  deleteSession,
  getOptionalUser,
} from "../accounts/security";
import { json, readJson } from "../shared/http";
import { enqueueJob } from "../shared/jobs";
import { limitLogin } from "../shared/rate-limit";
import { withCookie } from "../shared/router";
import type { RouteHandler } from "../shared/router";

export const authRoutes: RouteHandler = async ({
  request,
  env,
  parts,
  method,
  context,
}) => {
  if (parts[1] !== "auth") return null;

  if (
    parts.length === 4 &&
    parts[2] === "password-reset" &&
    method === "POST"
  ) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (parts[3] === "request") {
      const body = await readJson<{ email?: string }>(request);
      return json(
        await requestPasswordReset(env, body.email ?? "", ip),
        request,
        env,
      );
    }
    if (parts[3] === "confirm") {
      const body = await readJson<{
        email?: string;
        code?: string;
        newPassword?: string;
      }>(request);
      return json(
        await confirmPasswordReset(
          env,
          {
            email: body.email ?? "",
            code: body.code ?? "",
            newPassword: body.newPassword ?? "",
          },
          ip,
        ),
        request,
        env,
      );
    }
    return null;
  }

  if (parts.length !== 3) return null;

  if (parts[2] === "me" && method === "GET") {
    const user = await getOptionalUser(request, env);
    return json(
      { account: user ? await accountFromRow(env, user) : null },
      request,
      env,
    );
  }

  if ((parts[2] === "login" || parts[2] === "register") && method === "POST") {
    const body = await readJson<{
      identifier?: string;
      password?: string;
      code?: string;
      recoveryCode?: string;
    }>(request);
    await limitLogin(env, request, body.identifier ?? "");
    const result = await loginOrRegister(
      env,
      body.identifier ?? "",
      body.password ?? "",
      body.code,
      body.recoveryCode,
      request.headers.get("CF-Connecting-IP") || "unknown",
    );
    const response = json(
      { account: result.account, restored: Boolean(result.restored) },
      request,
      env,
    );
    if (result.created) {
      context.waitUntil(
        enqueueJob(env, {
          type: "notification.welcome",
          userId: result.userId,
        }),
      );
    }
    return withCookie(
      response,
      await createSession(env, result.userId, request),
    );
  }

  if (parts[2] === "logout" && method === "POST") {
    await deleteSession(request, env);
    const response = json({ ok: true }, request, env);
    return withCookie(response, clearSessionCookie(request));
  }

  return null;
};
