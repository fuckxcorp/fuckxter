# FuckXter 底层架构重构蓝图（v2）

本文档记录 FuckXter 在**保持现有 UI 视觉、样式、交互体验完全不变**的前提下，对全栈底层架构进行的彻底重整方案，同时作为 `fuckxter-app` 同步适配的契约清单。

## 一、重构原则

1. **UI 零视觉回归**：不改动现有 CSS 样式、页面结构语义、动画和交互逻辑，仅调整数据接入、状态管理、多语言渲染机制与服务层边界。
2. **单一事实来源（Single Source of Truth）**：前后端共享 `shared/` 契约、校验、富文本解析、分片哈希和游标编码，消除双份维护和隐式漂移。
3. **不可变内部标识**：数据库主键、外键、Durable Object 路由键与加密上下文全部使用不可变 ID，与可变的用户展示名（`handle`）彻底解耦。
4. **可测、可扩展、无全表扫描**：高并发热点路径消灭全表扫描、N+1 查询和不必要的 D1 写入；关键能力全部纳入 `pnpm test` 真实 SQLite 自动化测试。

---

## 二、核心重构维度

### 1. 共享契约层（`shared/`）

新建根级 `shared/` 目录，同时被 `worker/` 和 `src/` 引用：

| 模块                  | 职责                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shared/contracts.ts` | 统一 DTO（`Account`、`FeedUser`、`Post`、`Comment`、`Conversation`、`DirectMessage`、`Notification`、`UserProfile`、`UnreadCounts`、`StorageConfig`、`ApiErrorBody` 等） |
| `shared/rich-text.ts` | 统一的 URL / `fk://` 链接分词规则、`postShard` 哈希算法、正文与评论长度常量                                                                                              |
| `shared/cursor.ts`    | 唯一的 Base64URL 游标编解码工具（替代原先散落在 `posts.ts`、`notifications.ts`、`worker/shared/cursor.ts` 的 3 份副本）                                                  |
| `shared/locales.ts`   | 7 种语言元数据与 `Accept-Language` / Cookie 匹配算法（前后端边缘分发与客户端共用）                                                                                       |
| `shared/validate.ts`  | 轻量级运行时字段校验器，替代散落在各 route 里的手写类型判断                                                                                                              |

### 2. D1 Schema 一次性重整（`0026_core_overhaul.sql`）

在保留历史 `0001`–`0025` 迁移脚本的前提下，通过一次原子迁移 `0026_core_overhaul.sql` 彻底理顺底层表结构：

1. **不可变用户主键**：
   - 将 `users.id` 迁移为现有的不可变 `credential_id` 值，移除冗余列 `credential_id`。
   - 原来的加密 AAD（`user:${id}:totp`、`s3-config:${id}`）和恢复码 HMAC（`${id}:${code}`）**无需重加密、零数据损失平滑承接**。
   - 新增 `users.handle_key TEXT NOT NULL UNIQUE` 存放规范化后的小写 handle，展示用 `handle` 保留大小写；改用户名仅需更新 `users.handle` 和 `users.handle_key` 一行，彻底终结 10+ 张表级联锁表以及 `0011`/`0013`/`0014` 外键漏配 `ON UPDATE CASCADE` 导致无法改名的线上 bug。
2. **私信会话顺序不变量永久修复**：
   - `dm_threads(user_low_id, user_high_id)` 按不可变用户 ID 重新规范化排序，改用户名不再破坏顺序不变量，同时 `DirectMessageHub`（Durable Object）路由键 `idFromName(user.id)` 永久稳定。
3. **新增媒体引用索引表 `media_references`**：
   - 表结构：`(media_id TEXT NOT NULL, entity_type TEXT NOT NULL CHECK (entity_type IN ('post', 'comment', 'avatar')), entity_id TEXT NOT NULL, PRIMARY KEY (media_id, entity_type, entity_id))`，并建立 `(entity_type, entity_id)` 反向索引。
   - 迁移时从 `users.avatar_media_id`、`posts.media_json`、`comments.media_json` 自动回填。
   - `canViewMedia` 改为直接走主键索引查 `media_references`，彻底消灭每次图片请求全表扫 `posts` + `comments` + `json_each` 的性能炸弹。
4. **高频统计与鉴权优化**：
   - `getOptionalUser` 移除每次请求必跑的 `recovery_codes` 子查询，改为仅在 `accountFromRow` / `/auth/me` 等账号详情场景按需查询。
   - `serializePosts` 批量化：时间线和用户页的所有转发/引用原帖合并为一次 `WHERE p.id IN (...)` 查询，彻底消灭 N+1。

### 3. Cloudflare 基础设施与限流（`wrangler.toml`）

- 将高频写限流和浏览量/上传限流迁出 D1，在 `wrangler.toml` 新增 Cloudflare Rate Limiting 绑定：
  - `WRITE_LIMITER`（写操作源地址/用户级频控）
  - `VIEW_LIMITER`（浏览量上报频控）
  - `UPLOAD_LIMITER`（媒体上传频控）
- D1 `rate_limits` 仅保留**跨 IP 账号级登录防爆破**等需要强一致计数的安全逻辑，大幅降低 D1 写锁压力。
- 新增 `FUCKXTER_API_ORIGIN` 环境变量，消除 Worker 边缘渲染中硬编码的 `https://api.fuckxter.site`，自部署可零改代码直接运行。

### 4. Worker 后端领域拆解

- 将 1406 行的 `worker/posts/posts.ts` 拆分为：
  - `worker/posts/queries.ts`（公共 SQL 片段、可见性过滤、批量 `serializePosts`）
  - `worker/posts/timeline.ts`（推荐/最新/关注时间线、用户帖页、收藏夹）
  - `worker/posts/service.ts`（帖子 CRUD、点赞、转发、引用、收藏、浏览量）
  - `worker/posts/comments.ts`（评论树查询、发布、删除、评论互动）
  - `worker/posts/search.ts`（FTS5 全文检索与索引清理）
  - `worker/posts/media-access.ts`（`media_references` 维护与零全表扫描鉴权）
- 将 767 行的 `worker/posts/media.ts` 拆分为：
  - `worker/media/upload.ts`（图片魔数校验、代理上传、S3 预签名/落库、头像头图上传迁移）
  - `worker/media/delivery.ts`（R2/S3 读取、缩略图生成、CF Images 缩放、ETag 协商）
- 边缘页面渲染统一收口至 `worker/pages/`，共享 `shared/rich-text.ts` 与动态 `apiOrigin(env, url)`。

### 5. HTTP API 契约清理（`fuckxter-app` 同步清单）

本轮重构对不合理的旧接口做了以下清理（其余接口保持原语义）：

| 变更类型      | 旧接口 / 行为                                                        | 新接口 / 行为                                                                                                                        | 说明                                                                                                     |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 新增          | 无（原先拉完整 `/messages` + `/notice?limit=1` 拼未读数）            | `GET /me/unread` → `{ notifications, messages }`                                                                                     | 单次轻量查询获取双未读数                                                                                 |
| 清理重叠      | `GET/POST /notice` 与前端 `/notice` 页面路径冲突，靠 `Accept` 头猜测 | `GET /notifications`、`POST /notifications/read`（同时在 `api` 域或 `/api` 前缀下路由）                                              | 彻底消除同路径页面/JSON 歧义                                                                             |
| 清理重叠      | `GET /messages`、`/messages/:handle` 与前端 `/messages` 页面路径冲突 | `GET /dm/threads`、`GET/POST /dm/threads/:handle`、`POST /dm/threads/:handle/read`、`DELETE /dm/threads/:handle/:id`、`GET /dm/live` | 页面路径 `/messages` 与私信 API `/dm/*` 彻底分离                                                         |
| 统一 API 前缀 | 主站同域调用 API 依赖路径白名单猜测                                  | API 域名 `api.fuckxter.site` 直接挂根路径，主站同域统一支持 `/api/*` 转发到同一路由表                                                | 本地开发与反代自部署无歧义                                                                               |
| 用户标识      | `user.id` 等于小写用户名（改名后会变）                               | `user.id` 为不可变永久 ID，`user.handle` 为展示用户名                                                                                | 客户端按 `id` 做本地缓存主键更安全，路径参数仍使用 `handle`                                              |
| 会话字段      | `PATCH /me` 需同时传全量字段否则置空                                 | `PATCH /me` 仅更新实际传入的字段，未传字段保持原值                                                                                   | 修复“改一项资料必须重传全部字段”的缺陷                                                                   |
| 新增          | 登录页忘记密码邮箱验证码未接通                                       | `POST /auth/password-reset/request`、`POST /auth/password-reset/confirm`                                                             | 接入 Resend（`RESEND_API_KEY` secret + `MAIL_FROM`），6 位码 10 分钟过期、5 次输错作废、重置后吊销旧会话 |

### 6. Astro 多语言预构建 + Worker 语言分发

彻底移除原有的运行时 `MutationObserver` + `TreeWalker` + 40 项 `excluded` 白名单 + 首屏 800ms `i18n-pending` 隐藏遮罩：

1. **静态预构建**：Astro 为 7 种语言（`zh-CN`、`en`、`ja`、`ko`、`es`、`zh-Hant`、`vi-Hani`）预构建对应的多语言 HTML 产物（`/<locale>/...`），直接复用现有 `src/lib/i18n/locales/*.json` 中的全部 649 条翻译词条，零翻译流失。
2. **透明语言分发**：
   - 用户访问的所有 URL 保持完全不变（`/`、`/post/:handle/:slug`、`/user/:handle`、`/settings/profile` 等）。
   - Worker 根据 `fk_lang` Cookie > `Accept-Language` 请求头 > 默认 `zh-CN` 解析语言，直接从 `ASSETS` 读取 `/<locale><assetPath>` 返回，响应头携带 `Vary: Cookie, Accept-Language`（CDN 按语言隔离或短缓存）。
   - Astro `src/middleware.ts` 在本地开发时执行同一套语言解析和路由重写。
3. **动态文案与喃字兼容**：
   - 客户端 JS 动态渲染（toast、相对时间、动态列表）直接显式调用 `t(source, ...args)`。
   - 仅当当前语言为 `vi-Hani` 时保留喃字 SVG 字形降级渲染（`paintNom`），非 `vi-Hani` 零额外开销。
   - 切换语言时写入 `fk_lang` Cookie + `localStorage`，触发当前页面无痛切换至目标语言预构建版本。

### 7. 前端底层解耦（不动 UI 样式与布局）

- **统一 API 层（`src/lib/api/`）**：按领域拆分 `src/lib/accounts/api.ts`，抽离统一的 `xhrUpload` 消除头像/头图/S3 直传三份重复 XHR 代码，全部基于 `shared/contracts.ts` 强类型约束。
- **页面逻辑解耦**：将 `src/lib/feed/feed.ts` 与 `src/pages/{post,user,messages,notice,connections,saved,history,edit}/index.astro` 中巨型内联脚本拆出独立的状态/控制层模块（含独立的 DM WebSocket 自动重连管理器），页面模板仅做轻量挂载，DOM 结构与 CSS 保持 100% 一致。

---

## 三、分阶段执行与验证节奏

1. **阶段 1**：落地 `shared/` 共享契约与 `wrangler.toml` 限流/配置绑定。
2. **阶段 2**：落地 `0026_core_overhaul.sql` 迁移与 D1 不可变 ID + `media_references` + 批量序列化。
3. **阶段 3**：拆解 Worker 领域模块、清理 API 路由、重构边缘渲染与语言分发、补齐后端契约测试。
4. **阶段 4**：重构 Astro 多语言预构建与显式 `t()` 体系，移除 `MutationObserver` i18n。
5. **阶段 5**：拆解前端 API 与页面状态/控制层，全量执行 `pnpm test` 与 `pnpm check` 验收。
