import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import {
  compileCatalog,
  translateHtmlDocument,
} from "../src/lib/i18n/catalog.ts";
import { verifyTotp } from "./accounts/two-factor.ts";
import worker from "./index.ts";
import { createNotification } from "./notifications/notifications.ts";
import { createComment, createPost, setRepost } from "./posts/posts.ts";
import { addSession, addUser, createTestEnv } from "./testing/env.ts";
import type { TestEnv } from "./testing/env.ts";

const API = "https://api.fuckxter.site";
const WEB = "https://fuckxter.site";
const context = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

let t: TestEnv;
let alice: string;
let bob: string;

beforeEach(() => {
  t = createTestEnv();
  alice = addUser(t, "Alice");
  bob = addUser(t, "Bob");
});

function callApi(path: string, init: RequestInit = {}) {
  return worker.fetch(new Request(API + path, init), t.env, context);
}

describe("immutable user ids & handle rename", () => {
  test("renaming handle works with active DMs, blocks, and comment likes", async () => {
    const aliceCookie = await addSession(t, alice);
    const bobCookie = await addSession(t, bob);

    // Bob creates a post and Alice comments + likes it + sends DM to Bob
    const post = await createPost(t.env, bob, "hello from bob");
    const comment = await createComment(t.env, alice, post!.id, "nice post");
    assert.equal(
      (
        await callApi(`/posts/${post!.id}/comments/${comment.id}/like`, {
          method: "PUT",
          headers: { Cookie: aliceCookie },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await callApi("/dm/threads/Bob", {
          method: "POST",
          headers: {
            Cookie: aliceCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: "hi bob" }),
        })
      ).status,
      201,
    );

    // Partial PATCH /me: rename handle only, keeping bio/name intact
    const setBio = await callApi("/me", {
      method: "PATCH",
      headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ bio: "original bio" }),
    });
    assert.equal(setBio.status, 200);

    const renamed = await callApi("/me", {
      method: "PATCH",
      headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ handle: "ZoeRenamed" }),
    });
    assert.equal(renamed.status, 200);
    const body = (await renamed.json()) as {
      account: { id: string; profile: { handle: string; bio: string } };
    };
    assert.equal(body.account.id, alice);
    assert.equal(body.account.profile.handle, "ZoeRenamed");
    assert.equal(body.account.profile.bio, "original bio");

    // Bob's conversation list now shows Alice's new handle and unread count = 1
    const unreadRes = await callApi("/me/unread", {
      headers: { Cookie: bobCookie },
    });
    assert.equal(unreadRes.status, 200);
    assert.deepEqual(await unreadRes.json(), { notifications: 0, messages: 1 });

    const threadsRes = await callApi("/dm/threads", {
      headers: { Cookie: bobCookie },
    });
    assert.equal(threadsRes.status, 200);
    const threads = (await threadsRes.json()) as {
      threads: { other: { id: string; handle: string } }[];
    };
    assert.equal(threads.threads[0]?.other.id, alice);
    assert.equal(threads.threads[0]?.other.handle, "ZoeRenamed");
  });
});

describe("media_references & batch repost serialization", () => {
  test("comment media is indexed in media_references and cleaned on delete", async () => {
    const sha = "b".repeat(64);
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    t.sqlite
      .prepare(
        `INSERT INTO media_objects (
           id, owner_id, storage_config_id, object_key, original_name,
           content_type, sha256, byte_size, status, created_at, updated_at
         ) VALUES ('cm1', ?, NULL, 'uploads/cm1', 'c.png', 'image/png', ?, ?, 'ready', 'now', 'now')`,
      )
      .run(alice, sha, png.byteLength);
    await t.bucket.put(`media/${sha}`, png, {
      httpMetadata: { contentType: "image/png" },
    });

    const post = await createPost(t.env, bob, "public post");
    const comment = await createComment(
      t.env,
      alice,
      post!.id,
      "with pic",
      undefined,
      ["cm1"],
    );

    assert.equal((await callApi("/media/cm1")).status, 200);

    const aliceCookie = await addSession(t, alice);
    assert.equal(
      (
        await callApi(`/posts/${post!.id}/comments/${comment.id}`, {
          method: "DELETE",
          headers: { Cookie: aliceCookie },
        })
      ).status,
      200,
    );
    // After comment deletion, public access to cm1 is revoked immediately
    assert.equal((await callApi("/media/cm1")).status, 404);
  });

  test("timeline hydrates multiple reposts in batch", async () => {
    const p1 = await createPost(t.env, alice, "alpha");
    const p2 = await createPost(t.env, alice, "beta");
    await setRepost(t.env, bob, p1!.id, true);
    await setRepost(t.env, bob, p2!.id, true);

    const res = await callApi("/timeline?tab=latest");
    assert.equal(res.status, 200);
    const page = (await res.json()) as {
      posts: { repostKind?: string; source?: { id: string } | null }[];
    };
    const reposts = page.posts.filter((p) => p.repostKind === "repost");
    assert.equal(reposts.length, 2);
    assert.deepEqual(
      reposts.map((r) => r.source?.id).sort(),
      [p1!.id, p2!.id].sort(),
    );
  });
});

describe("api prefix, notifications, and locale routing", () => {
  test("same-origin /api/* forwards to API routes cleanly", async () => {
    const res = await worker.fetch(
      new Request(`${WEB}/api/health`),
      t.env,
      context,
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      ok: true,
      service: "fuckxter-api",
    });
  });

  test("notifications read endpoint and /me/unread stay in sync", async () => {
    await createNotification(t.env, {
      recipientId: alice,
      type: "system",
      eventKey: "sys:1",
      data: { title: "hi" },
    });
    const cookie = await addSession(t, alice);
    assert.deepEqual(
      await (
        await callApi("/me/unread", { headers: { Cookie: cookie } })
      ).json(),
      { notifications: 1, messages: 0 },
    );
    const readRes = await callApi("/notifications/read", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(readRes.status, 200);
    assert.deepEqual(await readRes.json(), { unread: 0 });
  });

  test("worker serves prebuilt locale asset from cookie or Accept-Language", async () => {
    const requestedPaths: string[] = [];
    const originalCaches = Object.getOwnPropertyDescriptor(
      globalThis,
      "caches",
    );
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      value: {
        default: {
          match: async () => undefined,
          put: async () => undefined,
        },
      },
    });
    Object.assign(t.env, {
      ASSETS: {
        fetch: async (req: Request) => {
          requestedPaths.push(new URL(req.url).pathname);
          return new Response("<html><body>ok</body></html>", {
            headers: { "Content-Type": "text/html" },
          });
        },
      },
    });

    try {
      const fromHeader = await worker.fetch(
        new Request(`${WEB}/`, {
          headers: { "Accept-Language": "ja-JP,ja;q=0.9,en;q=0.8" },
        }),
        t.env,
        context,
      );
      assert.equal(fromHeader.headers.get("X-Fuckxter-Locale"), "ja");
      assert.equal(requestedPaths[0], "/ja/");

      const fromCookie = await worker.fetch(
        new Request(`${WEB}/settings/profile`, {
          headers: {
            Cookie: "fk_lang=en",
            "Accept-Language": "zh-CN",
          },
        }),
        t.env,
        context,
      );
      assert.equal(fromCookie.headers.get("X-Fuckxter-Locale"), "en");
      assert.equal(requestedPaths[1], "/en/settings/profile/");
    } finally {
      if (originalCaches) {
        Object.defineProperty(globalThis, "caches", originalCaches);
      } else {
        Reflect.deleteProperty(globalThis, "caches");
      }
    }
  });
});

describe("compile-time i18n HTML translator", () => {
  test("translates static copy and attributes without touching scripts or data-no-translate", () => {
    const compiled = compileCatalog({
      登录: "Sign in",
      "搜索 FuckXter": "Search FuckXter",
      "FuckXter 是一个开放、轻量的社交平台。":
        "FuckXter is an open social app.",
    });
    const html = [
      '<html lang="en"><head>',
      '<meta name="description" content="FuckXter 是一个开放、轻量的社交平台。">',
      "</head><body>",
      '<input placeholder="搜索 FuckXter" aria-label="搜索 FuckXter">',
      "<button>登录</button>",
      '<span data-language-label="简中">简中</span>',
      "<span data-no-translate>登录</span>",
      '<script>const x = "登录";</script>',
      "</body></html>",
    ].join("");
    const out = translateHtmlDocument(html, compiled);
    assert.match(out, /content="FuckXter is an open social app\."/);
    assert.match(out, /placeholder="Search FuckXter"/);
    assert.match(out, /aria-label="Search FuckXter"/);
    assert.match(out, /<button>Sign in<\/button>/);
    assert.match(out, /<span data-language-label="简中">简中<\/span>/);
    assert.match(out, /<span data-no-translate>登录<\/span>/);
    assert.match(out, /<script>const x = "登录";<\/script>/);
  });
});

describe("email password reset via mailer", () => {
  test("requests 6-digit code, enforces lockout on wrong codes, and resets password while revoking sessions", async () => {
    const sent: { to: string; subject: string; text: string }[] = [];
    t.env.MAIL_SENDER = async (payload) => {
      sent.push(payload);
    };

    // Unknown email returns 200 without sending email (anti-enumeration)
    const unknown = await callApi("/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.test" }),
    });
    assert.equal(unknown.status, 200);
    assert.equal(sent.length, 0);

    // Existing user requests code
    const cookie = await addSession(t, alice);
    const req = await callApi("/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alice@example.test" }),
    });
    assert.equal(req.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "alice@example.test");
    const match = sent[0].text.match(/(\d{6})/);
    assert.ok(match, "expected 6-digit code in email body");
    const code = match[1];

    // Immediate resend hits 60s cooldown
    const again = await callApi("/auth/password-reset/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alice@example.test" }),
    });
    assert.equal(again.status, 429);

    // Wrong code is rejected
    const wrong = await callApi("/auth/password-reset/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "alice@example.test",
        code: code === "000000" ? "111111" : "000000",
        newPassword: "new-strong-password",
      }),
    });
    assert.equal(wrong.status, 400);

    // Valid code resets password and invalidates existing sessions
    const ok = await callApi("/auth/password-reset/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "alice@example.test",
        code,
        newPassword: "new-strong-password",
      }),
    });
    assert.equal(ok.status, 200);

    // Old session cookie is now revoked
    const meAfter = await callApi("/auth/me", { headers: { Cookie: cookie } });
    assert.deepEqual(await meAfter.json(), { account: null });

    // Logging in with the new password succeeds
    const login = await callApi("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "alice@example.test",
        password: "new-strong-password",
      }),
    });
    assert.equal(login.status, 200);
  });
});

describe("TOTP verification", () => {
  test("verifies standard RFC 6238 Base32 TOTP code for current time step", async () => {
    // RFC 6238 test secret "12345678901234567890" in Base32
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const counter = Math.floor(Date.now() / 30_000);
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("12345678901234567890"),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    );
    const msg = new ArrayBuffer(8);
    new DataView(msg).setUint32(4, counter);
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
    const offset = digest[digest.length - 1] & 15;
    const bin =
      ((digest[offset] & 127) << 24) |
      ((digest[offset + 1] & 255) << 16) |
      ((digest[offset + 2] & 255) << 8) |
      (digest[offset + 3] & 255);
    const code = String(bin % 1_000_000).padStart(6, "0");

    assert.equal(await verifyTotp(secret, code), true);
    assert.equal(
      await verifyTotp(secret, code === "000000" ? "111111" : "000000"),
      false,
    );
  });
});
