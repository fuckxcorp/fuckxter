import { MAX_POST_CHARS, MAX_POST_MEDIA } from "../../../shared/rich-text";
import {
  clearAccountDraft,
  readAccountDraft,
  saveAccountDraft,
  draftKey,
} from "./draft";
import { preloadPost, preloadUser } from "./post-request";
import { confirmTranslated, t } from "../i18n";
import { navigate } from "astro:transitions/client";
import {
  createPost,
  deletePost,
  getStorageOptions,
  getTimeline,
  recordPostViews,
  search,
  setFollow,
  toggleLike,
  toggleRepost,
  toggleSave,
  uploadMedia,
} from "../accounts/api";
import {
  getAccount,
  requestAuthentication,
  toFeedUser,
} from "../accounts/auth";
import {
  authorAvatar,
  disposePostMedia,
  avatarGradient,
  collapseSubmenus,
  el,
  fmtCount,
  hidePanel,
  isPanelOpen,
  postMetaText,
  renderPost,
  showPanel,
  setFollowButtonState,
  showToast,
  statusRow,
} from "../ui/dom";
import { ApiError, apiEndpoint } from "../core/http";
import { openPostShareMenu } from "../ui/share";
import { openPostRepostMenu, quotePost } from "../ui/repost";
import type {
  FeedTab,
  Post,
  PostMedia,
  SearchResult,
  StorageOption,
} from "../core/types";
import { dismissHomeSplash } from "../ui/splash";
import { postPath, userPath } from "../core/urls";

const MAX_CHARS = MAX_POST_CHARS;
const MAX_MEDIA = MAX_POST_MEDIA;

const COLUMN_STORAGE_KEY = "fk_columns";
const FEED_CACHE_TTL = 5 * 60_000;

interface CachedFeedPage {
  savedAt: number;
  page: {
    tab: FeedTab;
    posts: Post[];
    nextCursor: string | null;
  };
}

const memoryFeedCache = new Map<string, CachedFeedPage>();

function feedCacheKey(tab: FeedTab): string {
  const handle = getAccount()?.profile.handle ?? "guest";
  return `fk-feed-v1:${handle}:${tab}`;
}

function readCachedFeed(tab: FeedTab): CachedFeedPage["page"] | null {
  const key = feedCacheKey(tab);
  const inMem = memoryFeedCache.get(key);
  if (inMem && Date.now() - inMem.savedAt < FEED_CACHE_TTL) {
    return inMem.page;
  }
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedFeedPage;
    if (
      !parsed?.savedAt ||
      Date.now() - parsed.savedAt >= FEED_CACHE_TTL ||
      !Array.isArray(parsed.page?.posts)
    ) {
      sessionStorage.removeItem(key);
      return null;
    }
    memoryFeedCache.set(key, parsed);
    return parsed.page;
  } catch {
    return null;
  }
}

function writeCachedFeed(
  tab: FeedTab,
  page: { tab: FeedTab; posts: Post[]; nextCursor: string | null },
): void {
  const key = feedCacheKey(tab);
  const entry: CachedFeedPage = { savedAt: Date.now(), page };
  memoryFeedCache.set(key, entry);
  try {
    sessionStorage.setItem(key, JSON.stringify(entry));
  } catch {}
}

function invalidateFeedCache(): void {
  memoryFeedCache.clear();
  try {
    for (const tab of ["foryou", "latest", "following"] as const) {
      sessionStorage.removeItem(feedCacheKey(tab));
    }
  } catch {}
}

function feedSignature(posts: Post[]): string {
  return posts
    .map(
      (p) =>
        `${p.id}:${p.stats.likes}:${p.stats.replies}:${p.stats.reposts}:${p.text.length}`,
    )
    .join("|");
}

const COLUMN_QUERIES: [string, number][] = [
  ["(min-width: 2200px)", 4],
  ["(min-width: 1024px)", 3],
  ["(min-width: 700px)", 2],
];

export type ColumnChoice = "auto" | "1" | "2" | "3";

const autoColumnCount = (): number => {
  for (const [query, count] of COLUMN_QUERIES) {
    if (matchMedia(query).matches) return count;
  }
  return 1;
};

function readColumnChoice(): ColumnChoice {
  try {
    const stored = localStorage.getItem(COLUMN_STORAGE_KEY);
    if (
      stored === "auto" ||
      stored === "1" ||
      stored === "2" ||
      stored === "3"
    ) {
      return stored;
    }
  } catch {}

  // 未保存偏好时始终采用自适应列数；具体列数再由 autoColumnCount
  // 按当前视口决定，不能把首次访问固化成 1 列或 2 列偏好。
  return "auto";
}

interface FeedState {
  tab: FeedTab;
  cursor: string | null;
  done: boolean;
  loading: boolean;
  seq: number;
  search: string | null;
}

export interface FeedControls {
  syncUser: () => void;
  dispose: () => void;
}

function searchHead(result: SearchResult, exit: () => void): HTMLElement {
  const head = el("div", "search-head");
  const label = el("span");
  const strong = el("strong");
  strong.textContent = `“${result.query}”`;
  label.append(
    document.createTextNode(
      `搜索 ${strong.textContent} · ${result.users.length} 个用户 · ${result.posts.length} 条帖子`,
    ),
  );
  const exitBtn = el("button", "search-exit");
  exitBtn.type = "button";
  exitBtn.textContent = t("返回推荐流");
  exitBtn.addEventListener("click", exit);
  head.append(label, exitBtn);
  return head;
}

function searchUsersSection(result: SearchResult): HTMLElement | null {
  if (result.users.length === 0) return null;
  const section = el("section", "search-users");
  const title = el("h2", "search-users-title");
  title.textContent = t("用户");
  section.append(title);
  for (const user of result.users) {
    const row = el("div", "search-user");
    const avatar = authorAvatar(
      user.handle,
      user.name,
      "avatar",
      user.avatarUrl,
    );
    const copy = el("a", "search-user-copy");
    copy.href = userPath(user.handle);
    const name = el("strong");
    name.textContent = user.name;
    const handle = el("span");
    handle.textContent = `@${user.handle}`;
    const bio = el("p");
    bio.textContent = user.bio || t("这个人很懒，什么都没有写。");
    copy.append(name, handle, bio);
    row.append(avatar, copy);
    section.append(row);
  }
  return section;
}

export function mountFeed(container: HTMLElement): FeedControls {
  const feed = container.querySelector<HTMLElement>(".feed")!;
  dismissHomeSplash();
  const sentinel = container.querySelector<HTMLElement>(".sentinel")!;
  const spinner = sentinel.querySelector<HTMLElement>(".spinner")!;
  const tabs = [...container.querySelectorAll<HTMLButtonElement>(".tab")];
  const accountMenu = container.querySelector<HTMLElement>(
    "[data-role=account-menu]",
  );
  const composer = container.querySelector<HTMLElement>(".composer")!;
  const composerInput =
    container.querySelector<HTMLTextAreaElement>(".composer-input")!;
  const composerBtn = container.querySelector<HTMLButtonElement>(".post-btn")!;
  const charCount = container.querySelector<HTMLElement>(".char-count")!;
  const composerAuthHint = container.querySelector<HTMLElement>(
    "[data-role=composer-auth-hint]",
  )!;
  const mediaInput = container.querySelector<HTMLInputElement>(
    "[data-role=media-input]",
  )!;
  const attachMediaBtn = container.querySelector<HTMLButtonElement>(
    "[data-role=attach-media]",
  )!;
  const mediaStatus = container.querySelector<HTMLElement>(
    "[data-role=media-status]",
  )!;
  const mediaPreview = container.querySelector<HTMLElement>(
    "[data-role=media-preview]",
  )!;
  const mediaPreviewImages = container.querySelector<HTMLElement>(
    "[data-role=media-preview-images]",
  )!;
  const mediaHdrWrap = container.querySelector<HTMLElement>(
    "[data-role=media-hdr-wrap]",
  )!;
  const mediaHdrInput = container.querySelector<HTMLInputElement>(
    "[data-role=media-hdr]",
  )!;
  const mediaStorageWrap = container.querySelector<HTMLElement>(
    "[data-role=media-storage-wrap]",
  )!;
  const mediaStorageTrigger = container.querySelector<HTMLButtonElement>(
    "[data-role=media-storage-trigger]",
  )!;
  const mediaStorageValue = container.querySelector<HTMLElement>(
    "[data-role=media-storage-value]",
  )!;
  const mediaStorageMenu = container.querySelector<HTMLElement>(
    "[data-role=media-storage-menu]",
  )!;
  const visibilityTrigger = container.querySelector<HTMLButtonElement>(
    "[data-role=visibility-trigger]",
  );
  const visibilityValue = container.querySelector<HTMLElement>(
    "[data-role=visibility-value]",
  );
  const visibilityMenu = container.querySelector<HTMLElement>(
    "[data-role=visibility-menu]",
  );
  // visibility 在类型上是 optional，这里只需要实际的三个值。
  const VISIBILITY_LABELS: Record<NonNullable<Post["visibility"]>, string> = {
    public: "公开可见",
    mutual: "仅互关可见",
    private: "私密贴",
  };
  let selectedStorageId = "";
  let selectedVisibility: Post["visibility"] = "public";
  const searchInput =
    container.querySelector<HTMLInputElement>(".search-input")!;
  const composerAvatar =
    container.querySelector<HTMLElement>(".composer .avatar")!;
  let selectedMedia: PostMedia[] = [];
  let draftOwner = getAccount() ? draftKey(getAccount()!) : null;
  const clearDraft = () => clearAccountDraft(getAccount());
  const readDraft = () => readAccountDraft(getAccount());
  const saveDraft = (text: string) => {
    try {
      saveAccountDraft(getAccount(), text);
    } catch {
      showToast("草稿保存失败，请复制内容后再离开。");
    }
  };

  const hdrMedia = new Set<string>();
  const canUseHdr = (media: PostMedia[] | undefined): boolean =>
    Boolean(media?.some((item) => hdrMedia.has(item.id)));

  const applyHdrPreview = () => {
    mediaPreview.classList.toggle("is-hdr", mediaHdrInput.checked);
  };

  const readHdrChoice = (): boolean =>
    canUseHdr(selectedMedia) && mediaHdrInput.checked;

  /** 把已选/已有的图片直接显示在按钮下面，尺寸和帖子里的图片一致 */
  const showMediaPreview = (media: PostMedia[] | undefined) => {
    if (!media?.length) {
      mediaPreview.hidden = true;
      mediaHdrWrap.hidden = true;
      mediaHdrInput.checked = false;
      applyHdrPreview();
      mediaPreviewImages.replaceChildren();
      return;
    }
    mediaPreviewImages.replaceChildren(
      ...media.map((item) => {
        const preview = el("div", "composer-preview-item");
        const image = el("img", "media-image");
        image.src = item.url.startsWith("/") ? apiEndpoint(item.url) : item.url;
        image.alt = item.alt;
        const remove = el("button", "composer-preview-remove");
        remove.type = "button";
        remove.textContent = "移除";
        remove.setAttribute("aria-label", `移除附件 ${item.alt}`);
        remove.addEventListener("click", () => {
          selectedMedia = selectedMedia.filter((media) => media.id !== item.id);
          hdrMedia.delete(item.id);
          showMediaPreview(selectedMedia);
          syncComposer();
        });
        preview.append(image, remove);
        return preview;
      }),
    );
    mediaHdrWrap.hidden = !canUseHdr(media);
    mediaHdrInput.checked = media.some((item) => item.hdr === true);
    applyHdrPreview();
    mediaPreview.hidden = false;
  };
  let uploadingMedia = false;
  let failedMedia: File[] = [];
  let storageOptions: StorageOption[] | null = null;
  let storageOptionsPromise: Promise<void> | null = null;
  let storageOwner: string | null = null;
  let storageRequestId = 0;

  const menuChoice = (
    value: string,
    label: string,
    attr: string,
    checked: boolean,
  ): HTMLButtonElement => {
    const button = el("button", "menu-item");
    button.type = "button";
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", checked ? "true" : "false");
    button.dataset[attr] = value;
    const check = el("span", "menu-check");
    check.textContent = "✓";
    button.append(check, document.createTextNode(label));
    return button;
  };

  const setVisibility = (value: Post["visibility"]) => {
    selectedVisibility = value;
    if (visibilityValue)
      visibilityValue.textContent = t(VISIBILITY_LABELS[value ?? "public"]);
    visibilityMenu
      ?.querySelectorAll<HTMLButtonElement>("[data-visibility-choice]")
      .forEach((item) => {
        item.setAttribute(
          "aria-checked",
          item.dataset.visibilityChoice === value ? "true" : "false",
        );
      });
  };

  const storageLabel = (
    options: StorageOption[],
    emptyLabel = "平台存储",
  ): string => {
    const current = options.find((config) => config.id === selectedStorageId);
    if (!current) return t(emptyLabel);
    return `${current.name} · ${current.bucket}${
      current.isDefault ? t("（默认）") : ""
    }`;
  };

  const renderStorageMenu = (
    options: StorageOption[],
    emptyLabel = "平台存储",
  ) => {
    mediaStorageValue.textContent = storageLabel(options, emptyLabel);
    mediaStorageMenu.replaceChildren(
      menuChoice("", t(emptyLabel), "storageChoice", selectedStorageId === ""),
      ...options.map((config) =>
        menuChoice(
          config.id,
          `${config.name} · ${config.bucket}${
            config.isDefault ? t("（默认）") : ""
          }`,
          "storageChoice",
          config.id === selectedStorageId,
        ),
      ),
    );
  };

  const placeComposerSubmenu = (trigger: HTMLElement, submenu: HTMLElement) => {
    const rect = trigger.getBoundingClientRect();
    const anchor = trigger.parentElement!.getBoundingClientRect();
    const gap = 8;
    const width = submenu.offsetWidth;
    const height = submenu.offsetHeight;
    const edge = 8 + (Math.tan((12 * Math.PI) / 180) * height) / 2;
    const left = Math.max(edge, Math.min(rect.left, innerWidth - width - edge));
    const below = rect.bottom + gap;
    const top =
      below + height > innerHeight - 8 && rect.top > height + gap
        ? rect.top - height - gap
        : below;
    submenu.style.position = "absolute";
    submenu.style.right = "auto";
    submenu.style.bottom = "auto";
    submenu.style.left = `${left - anchor.left}px`;
    submenu.style.top = `${top - anchor.top}px`;
  };

  const pickerWraps = [mediaStorageWrap, visibilityMenu?.parentElement].filter(
    (node): node is HTMLElement => Boolean(node),
  );

  const closeComposerPickers = () => {
    for (const wrap of pickerWraps) {
      const submenu = wrap.querySelector<HTMLElement>(".submenu");
      const trigger = wrap.querySelector<HTMLButtonElement>(
        ".composer-picker-btn",
      );
      if (submenu) hidePanel(submenu);
      trigger?.setAttribute("aria-expanded", "false");
    }
    document.removeEventListener("click", onPickerDocClick, true);
  };

  const onPickerDocClick = (event: MouseEvent) => {
    const target = event.target as Node;
    if (pickerWraps.some((wrap) => wrap.contains(target))) return;
    closeComposerPickers();
  };

  const toggleComposerPicker = (
    trigger: HTMLButtonElement,
    submenu: HTMLElement,
  ) => {
    const willOpen = !isPanelOpen(submenu);
    if (willOpen) collapseSubmenus(container, submenu);
    closeComposerPickers();
    if (!willOpen) return;
    showPanel(submenu);
    trigger.setAttribute("aria-expanded", "true");
    placeComposerSubmenu(trigger, submenu);
    document.addEventListener("click", onPickerDocClick, true);
  };

  const loadStorageOptions = (owner: string): Promise<void> => {
    if (storageOptions) return Promise.resolve();
    if (storageOptionsPromise) return storageOptionsPromise;
    const requestId = ++storageRequestId;
    const request = getStorageOptions()
      .then((options) => {
        if (storageOwner !== owner) return;
        storageOptions = options;
        if (!options.some((config) => config.id === selectedStorageId)) {
          selectedStorageId = "";
        }
        renderStorageMenu(options);
      })
      .catch((error: unknown) => {
        if (storageOwner !== owner) return;
        // 读不到配置就静默用平台存储，不打扰用户
        storageOptions = [];
        selectedStorageId = "";
        renderStorageMenu([], "平台存储");
        console.error("Failed to load storage options", error);
      })
      .finally(() => {
        if (storageRequestId === requestId) storageOptionsPromise = null;
      });
    storageOptionsPromise = request;
    return request;
  };

  const syncComposerUser = () => {
    const account = getAccount();
    const me = toFeedUser(account);
    composerAvatar.setAttribute("style", avatarGradient(me.handle));
    composerAvatar.title = `@${me.handle}`;
    const image = document.createElement("img");
    image.className = "avatar-image";
    image.src = account?.avatarUrl
      ? account.avatarUrl.startsWith("/")
        ? apiEndpoint(account.avatarUrl)
        : account.avatarUrl
      : "/user.avif";
    image.alt = me.name;
    image.decoding = "async";
    composerAvatar.replaceChildren(image);
    composerAuthHint.hidden = Boolean(account);
    composerBtn.textContent = t(account ? "发帖" : "注册后发帖");
    const composerLength = [...composerInput.value].length;
    composerBtn.disabled =
      !account ||
      composerLength === 0 ||
      composerLength > MAX_CHARS ||
      uploadingMedia;
    composerInput.placeholder = t(
      account ? "有什么新鲜事？" : "注册后才能发帖",
    );
    mediaStorageWrap.hidden = !account;
    mediaStorageTrigger.disabled = !account;
    const ownerKey = account ? draftKey(account) : null;
    if (ownerKey !== draftOwner) {
      draftOwner = ownerKey;
      composerInput.value = readAccountDraft(account);
      composerInput.style.height = "";
      selectedMedia = [];
      hdrMedia.clear();
      showMediaPreview([]);
    }
    const owner = account?.profile.handle ?? null;
    if (owner !== storageOwner) {
      storageOwner = owner;
      storageRequestId += 1;
      storageOptions = null;
      storageOptionsPromise = null;
      selectedStorageId = "";
      renderStorageMenu([]);
    }
    if (!account) {
      selectedMedia = [];
      mediaInput.value = "";
      mediaStatus.hidden = true;
      showMediaPreview([]);
    }
  };
  syncComposerUser();

  let initialTab: FeedTab = "foryou";
  try {
    const saved = sessionStorage.getItem("fk-feed-tab");
    if (saved === "latest" || saved === "following" || saved === "foryou")
      initialTab = saved;
  } catch {}
  tabs.forEach((tab) =>
    tab.classList.toggle("is-active", tab.dataset.tab === initialTab),
  );
  const state: FeedState = {
    tab: initialTab,
    cursor: null,
    done: false,
    loading: false,
    seq: 0,
    search: null,
  };

  let columnsRoot: HTMLElement | null = null;
  let columns: HTMLElement[] = [];
  let activeColumnCount = 0;
  let columnPreference: ColumnChoice = readColumnChoice();
  const orderedPosts: HTMLElement[] = [];
  const postsById = new Map<string, Post>();

  const columnCount = (): number =>
    columnPreference === "auto" ? autoColumnCount() : Number(columnPreference);

  const buildColumns = (count: number): HTMLElement => {
    const root = el("div", "feed-columns");
    if (count > 1) root.classList.add("is-masonry");
    else root.classList.add("is-single");
    columns = Array.from({ length: count }, () => {
      const column = el("div", "feed-col");
      root.append(column);
      return column;
    });
    activeColumnCount = count;
    return root;
  };

  const estimatedHeight = (node: HTMLElement, width: number): number => {
    const post = node.dataset.postId
      ? postsById.get(node.dataset.postId)
      : null;
    if (node.classList.contains("post-placeholder"))
      return Number.parseFloat(node.style.height);
    return (
      132 +
      Math.min(
        post?.media?.length ? 2 : 4,
        Math.ceil((post?.text.length ?? 0) / Math.max(12, (width - 100) / 15)),
      ) *
        26 +
      (post?.media?.length
        ? Math.max(0, width - 100) * (post.media.length > 1 ? 0.86 : 1)
        : 0) +
      (post?.repostKind
        ? 180 +
          (post.source?.media?.length
            ? Math.max(0, width - 130) *
              (post.source.media.length > 1 ? 0.86 : 1)
            : 0)
        : 0)
    );
  };
  const placePosts = (nodes: HTMLElement[], fresh = false): void => {
    const width = columns[0]?.clientWidth || innerWidth / columns.length;
    const heights = fresh
      ? columns.map(() => 0)
      : columns.map((column) => column.offsetHeight);
    const fragments = columns.map(() => document.createDocumentFragment());
    for (const node of nodes) {
      const index = heights.indexOf(Math.min(...heights));
      heights[index] += estimatedHeight(node, width) + 16;
      fragments[index].append(node);
    }
    columns.forEach((column, index) => column.append(fragments[index]));
  };

  const ensureLayout = (): void => {
    const count = columnCount();
    if (columnsRoot && count === activeColumnCount) return;
    const root = buildColumns(count);
    if (columnsRoot) columnsRoot.replaceWith(root);
    else feed.append(root);
    columnsRoot = root;
    placePosts(orderedPosts, true);
  };

  const onMediaChange = () => ensureLayout();
  for (const [query] of COLUMN_QUERIES) {
    matchMedia(query).addEventListener("change", onMediaChange);
  }

  const viewedPosts = new Set<string>();
  const pendingViews = new Set<string>();
  let viewTimer = 0;
  let disposed = false;
  const flushViews = async () => {
    viewTimer = 0;
    const ids = [...pendingViews].slice(0, 20);
    ids.forEach((id) => pendingViews.delete(id));
    if (!ids.length || disposed) return;
    try {
      const page = await recordPostViews(ids);
      if (disposed) return;
      for (const result of page.views) {
        const post = postsById.get(result.id);
        if (!post) continue;
        post.stats.views = result.views;
        const node = orderedPosts.find(
          (node) => node.dataset.postId === result.id,
        );
        const meta = node?.querySelector<HTMLElement>(".post-meta");
        if (meta) meta.textContent = postMetaText(post, "relative");
      }
    } catch {
      ids.forEach((id) => viewedPosts.delete(id));
    }
    if (pendingViews.size && !disposed)
      viewTimer = window.setTimeout(() => void flushViews(), 600);
  };
  const viewObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const node = entry.target as HTMLElement;
        viewObserver.unobserve(node);
        const id = node.dataset.postId;
        if (!id || viewedPosts.has(id)) continue;
        viewedPosts.add(id);
        pendingViews.add(id);
      }
      if (pendingViews.size && !viewTimer)
        viewTimer = window.setTimeout(() => void flushViews(), 600);
    },
    { rootMargin: "0px 0px -10% 0px", threshold: 0.45 },
  );

  const cardHeights = new WeakMap<HTMLElement, number>();
  const sizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries)
      cardHeights.set(
        entry.target as HTMLElement,
        entry.borderBoxSize[0]?.blockSize ??
          entry.target.getBoundingClientRect().height,
      );
  });
  const evictCard = (node: HTMLElement, height: number): void => {
    if (
      node.classList.contains("post-placeholder") ||
      node.contains(document.activeElement) ||
      node.contains(getSelection()?.anchorNode ?? null)
    )
      return;
    const index = orderedPosts.indexOf(node);
    if (index < 0) return;
    const slot = el("div", "post-placeholder");
    slot.dataset.postId = node.dataset.postId;
    slot.style.height = `${height}px`;
    slot.setAttribute("aria-hidden", "true");
    viewObserver.unobserve(node);
    sizeObserver.unobserve(node);
    virtualObserver.unobserve(node);
    disposePostMedia(node);
    orderedPosts[index] = slot;
    node.replaceWith(slot);
    virtualObserver.observe(slot);
  };
  const virtualObserver = new IntersectionObserver(
    (entries) => {
      if (feedMotion || orderedPosts.length <= 60) return;
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        if (
          entry.isIntersecting &&
          node.classList.contains("post-placeholder")
        ) {
          const post = postsById.get(node.dataset.postId ?? "");
          const index = orderedPosts.indexOf(node);
          if (!post || index < 0) continue;
          const card = renderPost(post, true, true);
          virtualObserver.unobserve(node);
          orderedPosts[index] = card;
          node.replaceWith(card);
          virtualObserver.observe(card);
          sizeObserver.observe(card);
          viewObserver.observe(card);
        } else if (!entry.isIntersecting)
          evictCard(
            node,
            cardHeights.get(node) ?? entry.boundingClientRect.height,
          );
      }
    },
    { rootMargin: "1500px 0px" },
  );
  const trimCards = () => {
    if (disposed || feedMotion || orderedPosts.length <= 60) return;
    const offscreen = orderedPosts
      .filter((node) => !node.classList.contains("post-placeholder"))
      .map((node) => ({ node, rect: node.getBoundingClientRect() }))
      .filter(
        ({ rect }) => rect.bottom < -1500 || rect.top > innerHeight + 1500,
      );
    for (const { node, rect } of offscreen)
      evictCard(node, cardHeights.get(node) ?? rect.height);
  };

  const resetFeed = (head?: HTMLElement): void => {
    for (const node of orderedPosts) {
      viewObserver.unobserve(node);
      disposePostMedia(node);
    }
    orderedPosts.length = 0;
    postsById.clear();
    pendingViews.clear();
    sizeObserver.disconnect();
    virtualObserver.disconnect();
    feed.replaceChildren();
    if (head) feed.append(head);
    columnsRoot = null;
    activeColumnCount = 0;
    renderedTab = null;
    ensureLayout();
  };

  const addPosts = (posts: Post[]): void => {
    ensureLayout();
    const isInitialBatch = orderedPosts.length === 0;
    const nodes = posts
      .filter((post) => !postsById.has(post.id))
      .map((post, index) => {
        const node = renderPost(post, true, true);
        // 首屏前两条带图帖优先加载封面图，直接拉高 LCP 而不改任何布局与视觉
        if (isInitialBatch && index < 2) {
          const hero = node.querySelector<HTMLImageElement>(".media-image");
          if (hero) {
            hero.loading = "eager";
            hero.fetchPriority = "high";
          }
        }
        postsById.set(post.id, post);
        orderedPosts.push(node);
        viewObserver.observe(node);
        virtualObserver.observe(node);
        sizeObserver.observe(node);
        return node;
      });
    placePosts(nodes);
    requestAnimationFrame(trimCards);
  };

  /**
   * 用户刚发出的帖子优先留在本机信息流顶部。不要立刻重拉首页，
   * 否则服务端的时间/热度排序可能会把它挪走；刷新后再以服务器排序为准。
   */
  const addPostAtStart = (post: Post): HTMLElement => {
    feed.querySelectorAll(".status").forEach((node) => node.remove());
    const node = renderPost(post, true, true);
    if (post.viewer?.saved) {
      node
        .querySelector<HTMLElement>('.action[data-action="save"]')
        ?.classList.add("is-saved");
    }
    orderedPosts.unshift(node);
    postsById.set(post.id, post);
    // 多列布局也按照新的数组顺序重新分栏，确保视觉上的第一条就是新帖。
    activeColumnCount = 0;
    ensureLayout();
    viewObserver.observe(node);
    virtualObserver.observe(node);
    sizeObserver.observe(node);
    requestAnimationFrame(trimCards);
    return node;
  };

  const setSentinelBusy = (busy: boolean) => {
    sentinel.classList.toggle("is-done", state.done && !busy);
    spinner.style.visibility = busy ? "visible" : "hidden";
  };

  const sentinelReached = (): boolean => {
    const rect = sentinel.getBoundingClientRect();
    return rect.top - window.innerHeight < 360;
  };

  const renderError = (retry: () => void) => {
    feed.querySelectorAll(".status").forEach((node) => node.remove());
    const row = el("div", "status");
    row.append(
      document.createTextNode("加载失败。"),
      Object.assign(el("button", "retry-btn"), {
        type: "button",
        textContent: "重试",
      }),
    );
    row.querySelector("button")!.addEventListener("click", retry);
    feed.append(row);
  };

  let feedAnimations: Animation[] = [];
  let feedMotion: { entering: boolean; finished: Promise<void> } | null = null;
  let renderedTab: FeedTab | null = null;
  let renderedCursor: string | null = null;
  let renderedDone = false;

  const frozenStyles = new Map<
    HTMLElement,
    { opacity: string; transform: string }
  >();
  const restorePostStyles = () => {
    for (const [node, style] of frozenStyles) {
      node.style.opacity = style.opacity;
      node.style.transform = style.transform;
    }
    frozenStyles.clear();
  };

  const clearFeedMotion = (freeze = false) => {
    const snapshots =
      freeze && feedAnimations.length
        ? orderedPosts.map((node) => {
            const style = getComputedStyle(node);
            return { node, opacity: style.opacity, transform: style.transform };
          })
        : [];
    for (const animation of feedAnimations) animation.cancel();
    feedAnimations = [];
    feedMotion = null;
    for (const { node, opacity, transform } of snapshots) {
      if (!frozenStyles.has(node)) {
        frozenStyles.set(node, {
          opacity: node.style.opacity,
          transform: node.style.transform,
        });
      }
      node.style.opacity = opacity;
      node.style.transform = transform;
    }
    if (!freeze) {
      restorePostStyles();
      feed.classList.remove("is-switching");
      requestAnimationFrame(trimCards);
    }
  };

  const animatePosts = async (
    entering: boolean,
    resume = false,
    nodes = orderedPosts,
  ) => {
    if (feedMotion?.entering === entering) return feedMotion.finished;
    const interrupted = feedMotion !== null || resume;
    if (interrupted) clearFeedMotion(true);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const visible = nodes
      .map((node) => ({ node, rect: node.getBoundingClientRect() }))
      .filter(
        ({ node, rect }) =>
          !node.classList.contains("post-placeholder") &&
          rect.bottom > 0 &&
          rect.top < innerHeight,
      )
      .sort(
        (a, b) =>
          a.rect.top + a.rect.left * 0.45 - (b.rect.top + b.rect.left * 0.45),
      );
    const step = interrupted
      ? 0
      : Math.min(36, 180 / Math.max(1, visible.length - 1));
    const animations = visible.map(({ node }, index) => {
      const style = getComputedStyle(node);
      const opacity = entering && !interrupted ? 0 : Number(style.opacity);
      const remaining = entering ? 1 - opacity : opacity;
      return node.animate(
        [
          {
            opacity,
            transform:
              entering && !interrupted
                ? "translate(-10px, -8px) scale(0.98)"
                : style.transform,
          },
          {
            opacity: entering ? 1 : 0,
            transform: entering ? "none" : "translate(8px, 6px) scale(0.98)",
          },
        ],
        {
          duration: interrupted
            ? remaining < 0.001
              ? 0
              : Math.max(100, (entering ? 380 : 180) * remaining)
            : entering
              ? 380
              : 180,
          delay: index * step,
          easing: entering
            ? "cubic-bezier(0.25, 0.1, 0.25, 1)"
            : "cubic-bezier(0.4, 0, 0.6, 1)",
          fill: "both",
        },
      );
    });
    feedAnimations = animations;
    const finished = Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {});
    feedMotion = { entering, finished };
    await finished;
  };

  let timelineRequest: AbortController | null = null;
  let openingPost = false;
  const openPost = async (post: Post) => {
    if (openingPost || disposed) return;
    openingPost = true;
    const seq = ++state.seq;
    timelineRequest?.abort();
    state.loading = false;
    setSentinelBusy(false);
    preloadPost(post);
    feed.classList.add("is-switching");
    try {
      await animatePosts(false);
      if (disposed || seq !== state.seq) return;
      await navigate(postPath(post));
    } catch {
      if (!disposed && seq === state.seq) showToast("帖子加载失败。");
    } finally {
      if (!disposed && seq === state.seq) {
        openingPost = false;
        clearFeedMotion();
      }
    }
  };

  const loadPage = async (replace: boolean, transition = false) => {
    if (state.search !== null || (openingPost && !replace)) return;
    if (replace) openingPost = false;
    if (!replace && (state.loading || state.done || state.tab !== renderedTab))
      return;

    const seq = ++state.seq;
    timelineRequest?.abort();
    const controller = new AbortController();
    timelineRequest = controller;
    const interrupted = feedMotion !== null;
    if (replace && !transition) clearFeedMotion();
    state.loading = true;
    setSentinelBusy(true);
    if (transition && interrupted) void animatePosts(true, true);
    try {
      if (
        transition &&
        interrupted &&
        renderedTab === state.tab &&
        orderedPosts.length
      ) {
        state.cursor = renderedCursor;
        state.done = renderedDone;
        await animatePosts(true, true);
        return;
      }
      if (state.tab === "following" && !getAccount()) {
        resetFeed();
        state.cursor = null;
        state.done = true;
        feed.append(statusRow("登录后才能查看关注的人的帖子。"));
        return;
      }
      const cached = replace ? readCachedFeed(state.tab) : null;
      let paintedFromCache = false;
      let cachedSig = "";
      if (replace && cached && cached.posts.length > 0) {
        if (transition) {
          feed.classList.add("is-switching");
          await animatePosts(false);
          if (seq !== state.seq) return;
        }
        resetFeed();
        clearFeedMotion();
        if (transition) feed.classList.add("is-switching");
        addPosts(cached.posts);
        state.cursor = cached.nextCursor;
        state.done = cached.nextCursor === null;
        renderedTab = state.tab;
        renderedCursor = state.cursor;
        renderedDone = state.done;
        paintedFromCache = true;
        cachedSig = feedSignature(cached.posts);
        dismissHomeSplash();
        void animatePosts(true, false, orderedPosts);
      }

      const page = await getTimeline(
        state.tab,
        replace ? null : state.cursor,
        controller.signal,
      );
      if (seq !== state.seq) return;
      if (replace) {
        writeCachedFeed(state.tab, page);
        if (paintedFromCache && feedSignature(page.posts) === cachedSig) {
          state.cursor = page.nextCursor;
          state.done = page.nextCursor === null;
          renderedCursor = state.cursor;
          renderedDone = state.done;
          if (state.done && !feed.querySelector(".status")) {
            feed.append(statusRow("你已看完全部内容"));
          } else if (!state.done && sentinelReached()) {
            window.setTimeout(() => {
              if (seq === state.seq) loadPage(false);
            }, 0);
          }
          return;
        }
      }
      if (transition && !paintedFromCache) {
        feed.classList.add("is-switching");
        await animatePosts(false);
        if (seq !== state.seq) return;
      }
      if (replace) {
        resetFeed();
        clearFeedMotion();
        if (transition && !paintedFromCache) feed.classList.add("is-switching");
      }
      const previousCount = orderedPosts.length;
      addPosts(page.posts);
      state.cursor = page.nextCursor;
      state.done = page.nextCursor === null;
      renderedTab = state.tab;
      renderedCursor = state.cursor;
      renderedDone = state.done;
      if (!paintedFromCache) {
        await animatePosts(true, false, orderedPosts.slice(previousCount));
      }
      if (seq !== state.seq) return;
      if (state.done && orderedPosts.length === 0) {
        feed.append(
          statusRow(
            state.tab === "following"
              ? "关注的人还没有帖子，去发现更多用户吧。"
              : "还没有帖子，发布第一条吧。",
          ),
        );
      } else if (state.done) {
        feed.append(statusRow("你已看完全部内容"));
      } else if (sentinelReached()) {
        window.setTimeout(() => {
          if (seq === state.seq) loadPage(false);
        }, 0);
      }
    } catch {
      if (seq === state.seq && orderedPosts.length === 0) {
        if (transition) await animatePosts(true, true);
        if (seq === state.seq) renderError(() => loadPage(replace, transition));
      }
    } finally {
      if (seq === state.seq) {
        clearFeedMotion();
        state.loading = false;
        setSentinelBusy(false);
        if (replace) dismissHomeSplash();
      }
    }
  };

  const setSearchUrl = (query: string | null) => {
    const url = new URL(location.href);
    if (query) url.searchParams.set("q", query);
    else url.searchParams.delete("q");
    history.replaceState(
      history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  };

  const exitSearch = () => {
    state.search = null;
    state.done = false;
    state.cursor = null;
    composer.hidden = false;
    searchInput.value = "";
    setSearchUrl(null);
    loadPage(true);
  };

  const doSearch = async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query) {
      if (state.search !== null) exitSearch();
      return;
    }
    const seq = ++state.seq;
    openingPost = false;
    timelineRequest?.abort();
    clearFeedMotion();
    state.search = query;
    state.done = true;
    setSearchUrl(query);
    state.loading = true;
    composer.hidden = true;
    setSentinelBusy(true);
    try {
      const result = await search(query);
      if (seq !== state.seq) return;
      resetFeed(searchHead(result, exitSearch));
      const usersSection = searchUsersSection(result);
      if (usersSection) columnsRoot?.before(usersSection);
      if (result.users.length === 0 && result.posts.length === 0) {
        feed.append(statusRow("没有找到相关内容"));
      }
      addPosts(result.posts);
    } catch {
      if (seq === state.seq) renderError(() => doSearch(query));
    } finally {
      if (seq === state.seq) {
        state.loading = false;
        setSentinelBusy(false);
        dismissHomeSplash();
      }
    }
  };

  searchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void doSearch(searchInput.value);
  });

  mediaStorageTrigger.addEventListener("click", () => {
    const account = getAccount();
    if (!account) {
      requestAuthentication();
      return;
    }
    toggleComposerPicker(mediaStorageTrigger, mediaStorageMenu);
    void loadStorageOptions(account.profile.handle).then(() => {
      if (isPanelOpen(mediaStorageMenu)) {
        placeComposerSubmenu(mediaStorageTrigger, mediaStorageMenu);
      }
    });
  });

  mediaStorageMenu.addEventListener("click", (event) => {
    const item = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-storage-choice]",
    );
    if (!item || item.dataset.storageChoice === undefined) return;
    selectedStorageId = item.dataset.storageChoice;
    renderStorageMenu(storageOptions ?? []);
    closeComposerPickers();
  });

  visibilityTrigger?.addEventListener("click", () => {
    if (!visibilityMenu) return;
    toggleComposerPicker(visibilityTrigger, visibilityMenu);
  });

  visibilityMenu?.addEventListener("click", (event) => {
    const item = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-visibility-choice]",
    );
    const choice = item?.dataset.visibilityChoice;
    if (choice !== "public" && choice !== "mutual" && choice !== "private")
      return;
    setVisibility(choice);
    closeComposerPickers();
  });

  window.addEventListener("scroll", closeComposerPickers, { passive: true });
  window.addEventListener("resize", closeComposerPickers);

  const accountMenuObserver = accountMenu
    ? new MutationObserver(() => {
        if (!accountMenu.hidden) closeComposerPickers();
      })
    : null;
  accountMenuObserver?.observe(accountMenu!, {
    attributes: true,
    attributeFilter: ["hidden"],
  });

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      const next = tab.dataset.tab as FeedTab | undefined;
      if (!next) return;
      if (state.search === null && next === state.tab) return;
      if (state.search !== null) {
        state.search = null;
        composer.hidden = false;
        searchInput.value = "";
      }
      state.tab = next;
      try {
        sessionStorage.setItem("fk-feed-tab", next);
      } catch {}
      state.cursor = null;
      state.done = false;
      for (const item of tabs) item.classList.toggle("is-active", item === tab);
      setSearchUrl(null);
      void loadPage(true, true);
    });
  }

  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadPage(false);
    },
    { root: null, rootMargin: "360px" },
  );
  observer.observe(sentinel);

  const flashCount = (button: HTMLElement) => {
    const counter = button.querySelector<HTMLElement>(".action-count");
    if (!counter) return;
    counter.classList.remove("is-flash");
    void counter.offsetWidth;
    counter.classList.add("is-flash");
  };

  const setCount = (button: HTMLElement, count: number) => {
    button.querySelector<HTMLElement>(".action-count")!.textContent =
      count > 0 ? fmtCount(count) : "";
  };

  // 指针按下瞬间提前预热帖子详情、回帖与作者资料，把点击抬起+离场动画的 200ms 用来跑完网络往返
  feed.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      const avatarLink = target.closest<HTMLElement>(".avatar-link");
      if (avatarLink?.dataset.handle) {
        preloadUser(avatarLink.dataset.handle);
        return;
      }
      const mention = target.closest<HTMLAnchorElement>(
        ".inline-link[data-mention]",
      );
      if (mention?.dataset.mention) {
        preloadUser(mention.dataset.mention);
        return;
      }
      if (target.closest("button, input, textarea, .media-carousel")) return;
      const article = target.closest<HTMLElement>(".post");
      const id = article?.dataset.postId;
      const post = id ? postsById.get(id) : undefined;
      if (post) preloadPost(post);
    },
    { passive: true },
  );

  feed.addEventListener("click", async (event) => {
    if (feed.classList.contains("is-switching")) {
      event.preventDefault();
      return;
    }
    const target = event.target as HTMLElement;
    const permalink = target.closest<HTMLAnchorElement>(".post-permalink");
    if (permalink) {
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        permalink.target === "_blank"
      )
        return;
      const id = permalink.closest<HTMLElement>(".post")?.dataset.postId;
      const post = id ? postsById.get(id) : undefined;
      if (post) {
        event.preventDefault();
        await openPost(post);
      }
      return;
    }
    const avatarLink = target.closest<HTMLElement>(".avatar-link");
    if (avatarLink?.dataset.handle) {
      event.preventDefault();
      void navigate(userPath(avatarLink.dataset.handle));
      return;
    }

    const inlineLink = target.closest<HTMLAnchorElement>(".inline-link");
    if (inlineLink) {
      if (inlineLink.dataset.hashtag) {
        event.preventDefault();
        const query = `#${inlineLink.dataset.hashtag}`;
        searchInput.value = query;
        void doSearch(query);
        window.scrollTo({ top: 0 });
      } else if (inlineLink.dataset.mention) {
        event.preventDefault();
        void navigate(userPath(inlineLink.dataset.mention));
      }
      return;
    }

    if (target.closest(".post-repost-label")) return;

    const followButton = target.closest<HTMLButtonElement>(".follow-btn");
    if (followButton?.dataset.handle) {
      if (!getAccount()) {
        requestAuthentication();
        return;
      }
      followButton.disabled = true;
      const following = followButton.dataset.following !== "true";
      try {
        const result = await setFollow(followButton.dataset.handle, following);
        setFollowButtonState(followButton, result.following);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          requestAuthentication();
        }
      } finally {
        followButton.disabled = false;
      }
      return;
    }

    const button = target.closest<HTMLButtonElement>(".action");
    if (!button) {
      const article = target.closest<HTMLElement>(".post");
      if (
        !article ||
        target.closest(
          "a, button, input, textarea, .media-strip, .media-carousel, .post-source",
        ) ||
        (window.getSelection()?.toString() &&
          article.contains(window.getSelection()?.anchorNode ?? null))
      )
        return;
      const id = article?.dataset.postId;
      const post = id ? postsById.get(id) : undefined;
      if (post) await openPost(post);
      return;
    }

    const article = button.closest<HTMLElement>(".post");
    const id = article?.dataset.postId;
    const post = id ? postsById.get(id) : undefined;
    if (!id || !post) return;
    const action = button.dataset.action;

    if (action === "save") {
      const willSave = !button.classList.contains("is-saved");
      button.classList.toggle("is-saved", willSave);
      try {
        await toggleSave(post, willSave);
      } catch {
        button.classList.toggle("is-saved", !willSave);
      }
      return;
    }

    if (action === "like" || action === "repost") {
      if (!getAccount()) {
        requestAuthentication();
        return;
      }
      if (action === "repost") {
        const choice = await openPostRepostMenu(
          button,
          button.classList.contains("is-reposted"),
        );
        if (choice === "cancelled") return;
        if (choice === "quote") {
          const created = await quotePost(post);
          if (created) addPostAtStart(created);
          return;
        }
      }
      const activeClass = action === "like" ? "is-liked" : "is-reposted";
      const willActive = !button.classList.contains(activeClass);
      button.classList.toggle(activeClass, willActive);
      flashCount(button);
      const current = Number(button.dataset.count ?? "0");
      const optimistic = Math.max(0, current + (willActive ? 1 : -1));
      button.dataset.count = String(optimistic);
      setCount(button, optimistic);
      button.disabled = true;
      try {
        let serverCount: number;
        let serverActive: boolean;
        let resultPost: Post | undefined;
        let resultThreadId: string | null | undefined;
        if (action === "like") {
          const result = await toggleLike(id, willActive);
          serverCount = result.likes;
          serverActive = result.liked;
          invalidateFeedCache();
        } else {
          const result = await toggleRepost(id, willActive);
          serverCount = result.reposts;
          serverActive = result.reposted;
          resultPost = result.post;
          resultThreadId = result.threadId;
          invalidateFeedCache();
        }
        button.dataset.count = String(serverCount);
        setCount(button, serverCount);
        button.classList.toggle(activeClass, serverActive);
        if (action === "repost") {
          if (
            serverActive &&
            resultPost &&
            !orderedPosts.some((node) => node.dataset.postId === resultPost.id)
          ) {
            addPostAtStart(resultPost);
          } else if (!serverActive && resultThreadId) {
            for (const node of orderedPosts.filter(
              (node) => node.dataset.postId === resultThreadId,
            )) {
              disposePostMedia(node);
              viewObserver.unobserve(node);
              orderedPosts.splice(orderedPosts.indexOf(node), 1);
              node.remove();
            }
            postsById.delete(resultThreadId);
          }
          for (const node of orderedPosts.filter(
            (node) => node.dataset.postId === id,
          )) {
            const control = node.querySelector<HTMLButtonElement>(
              '[data-action="repost"]',
            )!;
            control.classList.toggle("is-reposted", serverActive);
            control.dataset.count = String(serverCount);
            setCount(control, serverCount);
          }
          showToast(serverActive ? "已转发到你的动态" : "已取消转发");
        }
      } catch (error) {
        button.classList.toggle(activeClass, !willActive);
        button.dataset.count = String(current);
        setCount(button, current);
        if (error instanceof ApiError && error.status === 401) {
          requestAuthentication();
        } else if (action === "repost") {
          showToast(
            error instanceof Error ? error.message : "转发失败，请重试。",
          );
        }
      } finally {
        button.disabled = false;
      }
      return;
    }

    if (action === "reply") {
      if (!getAccount()) {
        requestAuthentication();
        return;
      }
      preloadPost(post);
      void navigate(`${postPath(post)}#reply`);
      return;
    }

    if (action === "edit") {
      if (!post.viewer?.isAuthor) return;
      void navigate(`/edit?post=${encodeURIComponent(postPath(post))}`);
      return;
    }

    if (action === "delete") {
      if (!post.viewer?.isAuthor || !confirmTranslated("确定删除这条帖子吗？"))
        return;
      button.disabled = true;
      try {
        await deletePost(post.id);
        invalidateFeedCache();
        postsById.delete(post.id);
        for (const node of orderedPosts.filter(
          (node) => node.dataset.postId === post.id,
        )) {
          disposePostMedia(node);
          viewObserver.unobserve(node);
          orderedPosts.splice(orderedPosts.indexOf(node), 1);
          node.remove();
        }
        if (orderedPosts.length === 0) {
          feed.append(statusRow("还没有帖子，发布第一条吧。"));
        }
      } catch (error) {
        button.disabled = false;
        mediaStatus.textContent =
          error instanceof Error ? error.message : "删除失败，请重试。";
        mediaStatus.hidden = false;
      }
      return;
    }

    if (action === "share") {
      const result = await openPostShareMenu(button, post);
      if (result === "copied") showToast("链接已复制");
      if (result === "shared") showToast("已分享");
      if (result === "failed") showToast("分享失败");
    }
  });

  const syncComposer = () => {
    const length = [...composerInput.value].length;
    charCount.textContent = `${length} / ${MAX_CHARS}`;
    charCount.classList.toggle("is-over", length > MAX_CHARS);
    composerBtn.disabled =
      !getAccount() || length === 0 || length > MAX_CHARS || uploadingMedia;
  };

  const resetComposer = () => {
    showMediaPreview([]);
    composerInput.value = "";
    clearDraft();
    composerInput.style.height = "";
    selectedMedia = [];
    mediaStatus.textContent = "";
    mediaStatus.hidden = true;
    composerBtn.textContent = t(getAccount() ? "发帖" : "注册后发帖");
    syncComposer();
  };

  composerInput.addEventListener("input", () => {
    saveDraft(composerInput.value);
    syncComposer();
    composerInput.style.height = "auto";
    composerInput.style.height = `${composerInput.scrollHeight}px`;
  });
  const draft = readDraft();
  if (draft) {
    composerInput.value = draft;
    composerInput.style.height = "auto";
    composerInput.style.height = `${composerInput.scrollHeight}px`;
  }
  composerInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeComposerPickers();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!composerBtn.disabled) composerBtn.click();
    }
  });
  syncComposer();

  attachMediaBtn.addEventListener("click", () => {
    const account = getAccount();
    if (!account) {
      requestAuthentication();
      return;
    }
    void loadStorageOptions(account.profile.handle);
    mediaInput.click();
  });

  mediaHdrInput.addEventListener("change", applyHdrPreview);

  const uploadFiles = async (files: File[], keep: boolean) => {
    uploadingMedia = true;
    attachMediaBtn.disabled = true;
    mediaStatus.textContent = t("上传中…");
    mediaStatus.hidden = false;
    syncComposer();
    if (!keep) {
      selectedMedia = [];
      hdrMedia.clear();
    }
    failedMedia = [];
    const progress = files.map(() => 0);
    const mode =
      localStorage.getItem("fk-upload-mode") === "direct" ? "direct" : "proxy";
    const results = await Promise.allSettled(
      files.map(async (file, index) => {
        const { isHdrImage } = await import("../core/hdr");
        const hdr = await isHdrImage(file);
        const media = await uploadMedia(
          file,
          selectedStorageId || undefined,
          (percent) => {
            progress[index] = percent;
            const total = Math.round(
              progress.reduce((sum, value) => sum + value, 0) / files.length,
            );
            mediaStatus.textContent = `上传中 ${total}%`;
          },
          mode,
        );
        if (hdr) hdrMedia.add(media.id);
        return media;
      }),
    );
    const errors: unknown[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") selectedMedia.push(result.value);
      else {
        failedMedia.push(files[index]);
        errors.push(result.reason);
      }
    });
    showMediaPreview(selectedMedia);
    if (failedMedia.length) {
      const error = errors[0];
      const message =
        error instanceof ApiError && error.code === "STORAGE_REQUIRED"
          ? "请先在设置中配置自定义存储。"
          : `${failedMedia.length} 张图片上传失败`;
      const retry = el("button", "media-retry");
      retry.type = "button";
      retry.textContent = "重试";
      retry.addEventListener("click", () => {
        const pending = failedMedia;
        void uploadFiles(pending, true);
      });
      mediaStatus.replaceChildren(
        document.createTextNode(`${message} · `),
        retry,
      );
      mediaStatus.hidden = false;
      if (error instanceof ApiError && error.status === 401) {
        requestAuthentication();
      }
    } else {
      mediaStatus.hidden = true;
    }
    uploadingMedia = false;
    attachMediaBtn.disabled = false;
    mediaInput.value = "";
    syncComposer();
  };

  mediaInput.addEventListener("change", async () => {
    const selected = [...(mediaInput.files ?? [])];
    if (selected.length + selectedMedia.length > MAX_MEDIA) {
      mediaStatus.textContent = `每条帖子最多上传 ${MAX_MEDIA} 张图片。`;
      mediaStatus.hidden = false;
      mediaInput.value = "";
      return;
    }
    const files = selected;
    if (!files.length) return;
    try {
      await uploadFiles(files, true);
    } catch (error) {
      mediaStatus.textContent =
        error instanceof Error ? error.message : "图片上传失败";
      uploadingMedia = false;
      attachMediaBtn.disabled = false;
      mediaInput.value = "";
      syncComposer();
    }
  });

  composerBtn.addEventListener("click", async () => {
    if (!getAccount()) {
      requestAuthentication();
      return;
    }
    const text = composerInput.value.trim();
    if (!text) return;
    const label = composerBtn.textContent;
    composerBtn.disabled = true;
    composerBtn.textContent = t("发送中…");
    mediaStatus.textContent = "";
    mediaStatus.hidden = true;
    try {
      let created: Post | null = null;
      created = await createPost(
        text,
        selectedMedia.map((media) => media.id),
        selectedVisibility,
        readHdrChoice(),
      );
      if (state.search !== null) {
        searchInput.value = "";
        state.search = null;
      }
      composer.hidden = false;
      resetComposer();
      window.scrollTo({ top: 0 });
      if (created) {
        invalidateFeedCache();
        addPostAtStart(created);
      } else {
        // 编辑已有帖子仍以服务端结果更新当前列表。
        state.cursor = null;
        state.done = false;
        await loadPage(true);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        composerBtn.textContent = t("注册后发帖");
        composerBtn.disabled = false;
        requestAuthentication();
        return;
      }
      const message =
        error instanceof Error ? error.message : "发送失败，请稍后重试。";
      composerBtn.textContent = t("发送失败");
      mediaStatus.textContent = message;
      mediaStatus.hidden = false;
      setTimeout(() => {
        composerBtn.textContent = label;
        syncComposer();
      }, 1600);
      return;
    }
    composerBtn.textContent = label;
  });

  const initialQuery = new URL(location.href).searchParams.get("q")?.trim();
  if (initialQuery) {
    searchInput.value = initialQuery;
    void doSearch(initialQuery);
  } else {
    void loadPage(true);
  }

  return {
    syncUser: syncComposerUser,
    dispose: () => {
      disposed = true;
      state.seq += 1;
      timelineRequest?.abort();
      window.clearTimeout(viewTimer);
      pendingViews.clear();
      sizeObserver.disconnect();
      virtualObserver.disconnect();
      clearFeedMotion();
      observer.disconnect();
      for (const node of orderedPosts) disposePostMedia(node);
      viewObserver.disconnect();
      accountMenuObserver?.disconnect();
      closeComposerPickers();
      window.removeEventListener("scroll", closeComposerPickers);
      window.removeEventListener("resize", closeComposerPickers);
      for (const [query] of COLUMN_QUERIES) {
        matchMedia(query).removeEventListener("change", onMediaChange);
      }
    },
  };
}
