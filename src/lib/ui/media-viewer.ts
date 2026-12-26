interface Spring {
  x: number;
  v: number;
}

function stepSpring(
  state: Spring,
  target: number,
  omega: number,
  dt: number,
): void {
  const dx = state.x - target;
  const exp = Math.exp(-omega * dt);
  state.x = target + (dx + (state.v + omega * dx) * dt) * exp;
  state.v = (state.v - omega * (state.v + omega * dx) * dt) * exp;
}

function isSettled(state: Spring, target: number): boolean {
  return Math.abs(state.x - target) <= 0.004 && Math.abs(state.v) <= 0.025;
}

type Quad = readonly [
  readonly [number, number],
  readonly [number, number],
  readonly [number, number],
  readonly [number, number],
];

const FULL_QUAD: Quad = [
  [0, 0],
  [100, 0],
  [100, 100],
  [0, 100],
];

// 與 global.css 中漫畫分格完全一致的四頂點斜切多邊形（百分比座標）
const COMIC_3_POLYS: readonly Quad[] = [
  [
    [0, 0],
    [53.4, 0],
    [43.4, 100],
    [0, 100],
  ],
  [
    [54.6, 0],
    [100, 0],
    [100, 45.2],
    [49.3, 52.2],
  ],
  [
    [49.3, 53.8],
    [100, 46.8],
    [100, 100],
    [44.6, 100],
  ],
];

const COMIC_4_POLYS: readonly Quad[] = [
  [
    [0, 0],
    [54.4, 0],
    [49.1, 52.2],
    [0, 45.2],
  ],
  [
    [55.6, 0],
    [100, 0],
    [100, 39.2],
    [50.9, 46.2],
  ],
  [
    [0, 46.8],
    [49.1, 53.8],
    [44.4, 100],
    [0, 100],
  ],
  [
    [50.9, 47.8],
    [100, 40.8],
    [100, 100],
    [45.6, 100],
  ],
];

const COMIC_9_POLYS: readonly Quad[] = [
  [
    [0, 0],
    [100, 0],
    [84.57, 100],
    [0, 93.96],
  ],
  [
    [19.57, 0],
    [88.81, 0],
    [100, 100],
    [0, 94.58],
  ],
  [
    [0, 0],
    [100, 0],
    [100, 100],
    [14.61, 96.6],
  ],
  [
    [0, 0],
    [80.25, 3.41],
    [100, 94.92],
    [0, 100],
  ],
  [
    [0, 0],
    [100, 7.46],
    [85.64, 93.38],
    [12.31, 100],
  ],
  [
    [22.31, 0],
    [100, 4.34],
    [100, 93.34],
    [0, 100],
  ],
  [
    [0, 6.65],
    [100, 0],
    [80.21, 100],
    [0, 100],
  ],
  [
    [20.73, 4.08],
    [85.19, 0],
    [100, 100],
    [0, 100],
  ],
  [
    [0, 6.77],
    [100, 0],
    [100, 100],
    [12.38, 100],
  ],
];

const COMIC_MANY_POLY: Quad = [
  [6, 0],
  [100, 0],
  [94, 100],
  [0, 100],
];

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FlipState {
  dx: number;
  dy: number;
  scale: number;
  startPoly: Quad | null;
}

function getSourceGeometry(
  source: HTMLImageElement,
): { box: Box; poly: Quad | null; isCover: boolean } | null {
  if (!source.isConnected) return null;
  const comicList = source.closest<HTMLElement>(".media-list.is-comic");
  const mediaItem = source.closest<HTMLElement>(".media");
  if (comicList && mediaItem) {
    const count = comicList.dataset.comicCount;
    if (count === "3" || count === "4") {
      const index = [...comicList.children].indexOf(mediaItem);
      const poly =
        (count === "3" ? COMIC_3_POLYS[index] : COMIC_4_POLYS[index]) ?? null;
      const listRect = comicList.getBoundingClientRect();
      if (poly && listRect.width > 0 && listRect.height > 0) {
        return {
          box: {
            left: listRect.left,
            top: listRect.top,
            width: listRect.width,
            height: listRect.height,
          },
          poly,
          isCover: true,
        };
      }
    } else if (count === "9") {
      const index = [...comicList.children].indexOf(mediaItem);
      const poly = COMIC_9_POLYS[index] ?? null;
      const rect = mediaItem.getBoundingClientRect();
      if (poly && rect.width > 0 && rect.height > 0) {
        return {
          box: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
          poly,
          isCover: true,
        };
      }
    } else if (count === "many") {
      const rect = mediaItem.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return {
          box: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
          poly: COMIC_MANY_POLY,
          isCover: true,
        };
      }
    }
  }
  const rect = source.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    box: {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    },
    poly: null,
    isCover: false,
  };
}

function measureViewerImageBox(image: HTMLImageElement, isTall: boolean): Box {
  const prevTransform = image.style.transform;
  const prevClip = image.style.clipPath;
  image.style.transform = "none";
  image.style.clipPath = "none";
  const rect = image.getBoundingClientRect();
  image.style.transform = prevTransform;
  image.style.clipPath = prevClip;
  if (rect.width > 16 && rect.height > 16) {
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxW = Math.max(120, vw - 32);
  const maxH = Math.max(120, vh - 64);
  const ratio =
    (image.naturalWidth || maxW) / Math.max(1, image.naturalHeight || maxH);
  let width = Math.min(image.naturalWidth || maxW, maxW);
  let height = width / ratio;
  if (!isTall && height > maxH) {
    height = maxH;
    width = height * ratio;
  }
  return {
    left: (vw - width) / 2,
    top: isTall ? 32 : (vh - height) / 2,
    width,
    height,
  };
}

function computeFlipState(
  source: HTMLImageElement | null,
  viewerImage: HTMLImageElement,
  isTall: boolean,
): FlipState {
  const geom = source ? getSourceGeometry(source) : null;
  if (!geom) return { dx: 0, dy: 24, scale: 0.9, startPoly: null };
  const from = geom.box;
  const to = measureViewerImageBox(viewerImage, isTall);
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sx = from.width / Math.max(1, to.width);
  const sy = from.height / Math.max(1, to.height);
  // 漫畫分格使用 object-fit: cover，以較大軸對齊縮圖真實縮放比，展開起點與原格像素精準貼合
  const rawScale = geom.isCover ? Math.max(sx, sy) : Math.min(sx, sy);
  const scale = Math.max(0.18, Math.min(1, rawScale));
  return { dx, dy, scale, startPoly: geom.poly };
}

function interpolateQuad(start: Quad, progress: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const [sx, sy] = start[i];
    const [ex, ey] = FULL_QUAD[i];
    const x = sx + (ex - sx) * progress;
    const y = sy + (ey - sy) * progress;
    pts.push(`${x.toFixed(2)}% ${y.toFixed(2)}%`);
  }
  return `polygon(${pts.join(", ")})`;
}

let mounted = false;

export function installMediaViewer(): void {
  if (mounted) return;
  mounted = true;

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const posSpring: Spring = { x: 0, v: 0 };
  const clipSpring: Spring = { x: 0, v: 0 };

  let open = false;
  let rafId = 0;
  let lastTime = 0;
  let loadToken = 0;
  let group: HTMLImageElement[] = [];
  let activeIndex = 0;
  let currentFlip: FlipState = { dx: 0, dy: 24, scale: 0.9, startPoly: null };
  let activeDialog: HTMLDialogElement | null = null;
  let activeBg: HTMLElement | null = null;
  let activeImage: HTMLImageElement | null = null;
  let stepAnim: Animation | null = null;
  let touchStartX = 0;
  let touchStartY = 0;

  const getViewer = () =>
    document.querySelector<HTMLDialogElement>("[data-media-viewer]");

  const getControls = (viewer: HTMLDialogElement) => ({
    bg: viewer.querySelector<HTMLElement>("[data-viewer-bg]"),
    image: viewer.querySelector<HTMLImageElement>("img"),
    prev: viewer.querySelector<HTMLButtonElement>("[data-viewer-prev]"),
    next: viewer.querySelector<HTMLButtonElement>("[data-viewer-next]"),
    counter: viewer.querySelector<HTMLElement>("[data-viewer-counter]"),
  });

  const syncGalleryControls = (viewer: HTMLDialogElement) => {
    const { prev, next, counter } = getControls(viewer);
    const multi = group.length > 1;
    if (prev) {
      prev.hidden = !multi;
      prev.disabled = activeIndex <= 0;
    }
    if (next) {
      next.hidden = !multi;
      next.disabled = activeIndex >= group.length - 1;
    }
    if (counter) {
      counter.hidden = !multi;
      counter.textContent = multi ? `${activeIndex + 1} / ${group.length}` : "";
    }
  };

  const applySourceToViewer = (
    viewer: HTMLDialogElement,
    source: HTMLImageElement,
  ) => {
    const { image } = getControls(viewer);
    if (!image) return;
    const token = ++loadToken;
    const isTall =
      Boolean(source.closest(".media.is-tall")) ||
      (source.naturalWidth > 0 &&
        source.naturalHeight > source.naturalWidth * 2);
    const isHdr = Boolean(source.closest(".media.is-hdr"));

    image.classList.remove("is-image-error");
    viewer.classList.toggle("is-tall", isTall);
    viewer.classList.toggle("is-hdr", isHdr);
    image.alt = source.alt;

    const quickSrc = source.currentSrc || source.src;
    const fullSrc = source.dataset.fullSrc || quickSrc;
    image.src = quickSrc;

    if (fullSrc && fullSrc !== quickSrc) {
      const preloader = new Image();
      preloader.referrerPolicy = "no-referrer";
      preloader.onload = () => {
        if (token !== loadToken || !viewer.open || !open) return;
        image.src = fullSrc;
        if (
          preloader.naturalWidth > 0 &&
          preloader.naturalHeight > preloader.naturalWidth * 2
        ) {
          viewer.classList.add("is-tall");
        }
      };
      preloader.src = fullSrc;
    }
  };

  const renderFrame = () => {
    const bg = activeBg;
    const image = activeImage;
    if (!image) return;
    const p = Math.max(0, Math.min(1, posSpring.x));
    const cp = Math.max(0, Math.min(1, clipSpring.x));
    const rest = 1 - p;
    const tx = currentFlip.dx * rest;
    const ty = currentFlip.dy * rest;
    const sc = currentFlip.scale + (1 - currentFlip.scale) * p;

    if (bg) bg.style.opacity = p.toFixed(4);
    image.style.transform =
      rest > 0.001
        ? `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`
        : "";

    // 若來源為漫畫斜切格，由該格的真實四邊形非線性平滑補全展開為完整矩形（收回時再摺回原斜切格）
    if (currentFlip.startPoly && cp < 0.998) {
      image.style.clipPath = interpolateQuad(currentFlip.startPoly, cp);
    } else {
      image.style.clipPath = "";
    }

    // 展開瞬間已與原圖重疊直接滿不透明，收回貼回原格尾段平滑淡隱無斷層
    const alpha = open
      ? Math.min(1, p * 5 + 0.35)
      : Math.max(0, Math.min(1, p * 3.5));
    image.style.opacity = alpha.toFixed(4);
  };

  const finishClose = () => {
    const viewer = activeDialog;
    const bg = activeBg;
    const image = activeImage;
    stepAnim?.cancel();
    stepAnim = null;
    document.documentElement.classList.remove("viewer-open");
    if (viewer) {
      viewer.classList.remove("is-visible", "is-tall", "is-hdr");
      if (viewer.open) viewer.close();
    }
    if (bg) bg.style.opacity = "0";
    if (image) {
      image.style.transform = "";
      image.style.clipPath = "";
      image.style.opacity = "";
      image.removeAttribute("src");
      image.alt = "";
    }
    group = [];
    activeIndex = 0;
    activeDialog = null;
    activeBg = null;
    activeImage = null;
  };

  const tick = (now: number) => {
    const dt = lastTime
      ? Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000))
      : 1 / 60;
    lastTime = now;

    const target = open ? 1 : 0;
    // 位置與斜切補全各自以臨界阻尼非線性步進：
    // 打開時先從斜切原形飛出再俐落補全四邊；收回時先摺回斜切形狀再乾脆歸位原格
    stepSpring(posSpring, target, open ? 19.5 : 23, dt);
    stepSpring(clipSpring, target, open ? 16.5 : 27, dt);
    renderFrame();

    if (isSettled(posSpring, target) && isSettled(clipSpring, target)) {
      posSpring.x = target;
      posSpring.v = 0;
      clipSpring.x = target;
      clipSpring.v = 0;
      renderFrame();
      rafId = 0;
      lastTime = 0;
      if (!open) finishClose();
      return;
    }

    rafId = requestAnimationFrame(tick);
  };

  const ensureRunning = () => {
    if (rafId) return;
    lastTime = 0;
    rafId = requestAnimationFrame(tick);
  };

  const openViewer = (target: HTMLImageElement) => {
    const viewer = getViewer();
    if (!viewer) return;
    const { bg, image } = getControls(viewer);
    if (!image) return;

    stepAnim?.cancel();
    stepAnim = null;
    const list = target.closest(".media-list");
    const siblings = list
      ? [...list.querySelectorAll<HTMLImageElement>("img.media-image")]
      : [target];
    group = siblings.length ? siblings : [target];
    activeIndex = Math.max(0, group.indexOf(target));
    activeDialog = viewer;
    activeBg = bg;
    activeImage = image;

    applySourceToViewer(viewer, target);
    syncGalleryControls(viewer);

    document.documentElement.classList.add("viewer-open");
    if (!viewer.open) viewer.showModal();
    viewer.scrollTop = 0;

    currentFlip = computeFlipState(
      target,
      image,
      viewer.classList.contains("is-tall"),
    );
    open = true;
    viewer.classList.add("is-visible");

    if (reduced.matches) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      posSpring.x = 1;
      posSpring.v = 0;
      clipSpring.x = 1;
      clipSpring.v = 0;
      renderFrame();
      return;
    }

    if (posSpring.x < 0.05) {
      posSpring.v = 3.2;
      clipSpring.v = 2.4;
    }
    renderFrame();
    ensureRunning();
  };

  const closeViewer = () => {
    const viewer = activeDialog ?? getViewer();
    const image = activeImage ?? viewer?.querySelector<HTMLImageElement>("img");
    if (!viewer || !viewer.open || !image) return;
    if (!open && rafId) return;

    stepAnim?.cancel();
    stepAnim = null;
    const currentSource = group[activeIndex] ?? null;
    currentFlip = computeFlipState(
      currentSource,
      image,
      viewer.classList.contains("is-tall"),
    );
    open = false;
    viewer.classList.remove("is-visible");

    if (reduced.matches) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      posSpring.x = 0;
      posSpring.v = 0;
      clipSpring.x = 0;
      clipSpring.v = 0;
      finishClose();
      return;
    }

    if (posSpring.x > 0.95) {
      posSpring.v = -2.8;
      clipSpring.v = -3.4;
    }
    ensureRunning();
  };

  const stepImage = (delta: number) => {
    const viewer = activeDialog;
    if (!viewer || !viewer.open || !open || group.length < 2) return;
    const nextIndex = Math.max(
      0,
      Math.min(group.length - 1, activeIndex + delta),
    );
    if (nextIndex === activeIndex) return;
    activeIndex = nextIndex;
    const source = group[activeIndex];
    applySourceToViewer(viewer, source);
    syncGalleryControls(viewer);
    viewer.scrollTop = 0;

    if (!reduced.matches && activeImage) {
      stepAnim?.cancel();
      stepAnim = activeImage.animate(
        [
          {
            opacity: 0.45,
            transform: `translate3d(${delta > 0 ? 32 : -32}px, 0, 0) scale(0.97)`,
          },
          { opacity: 1, transform: "none" },
        ],
        { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  };

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (
        target instanceof HTMLImageElement &&
        target.matches(".media-image")
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        openViewer(target);
        return;
      }
      const viewer = getViewer();
      if (!viewer || !viewer.open) return;
      if (target instanceof Element) {
        if (target.closest("[data-viewer-prev]")) {
          event.stopPropagation();
          stepImage(-1);
          return;
        }
        if (target.closest("[data-viewer-next]")) {
          event.stopPropagation();
          stepImage(1);
          return;
        }
        if (target.closest("[data-viewer-close]")) {
          event.stopPropagation();
          closeViewer();
          return;
        }
      }
      if (target === viewer || target === activeBg) {
        closeViewer();
      }
    },
    true,
  );

  document.addEventListener(
    "cancel",
    (event) => {
      const viewer = getViewer();
      if (!viewer || event.target !== viewer) return;
      event.preventDefault();
      closeViewer();
    },
    true,
  );

  document.addEventListener("keydown", (event) => {
    const viewer = activeDialog;
    if (!viewer || !viewer.open || !open) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepImage(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      stepImage(1);
    }
  });

  document.addEventListener(
    "touchstart",
    (event) => {
      if (!activeDialog?.open || event.touches.length !== 1) return;
      touchStartX = event.touches[0].clientX;
      touchStartY = event.touches[0].clientY;
    },
    { passive: true },
  );

  document.addEventListener(
    "touchend",
    (event) => {
      if (!activeDialog?.open || !open || event.changedTouches.length !== 1)
        return;
      const dx = event.changedTouches[0].clientX - touchStartX;
      const dy = event.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        stepImage(dx < 0 ? 1 : -1);
      }
    },
    { passive: true },
  );

  document.addEventListener("astro:before-swap", () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    open = false;
    posSpring.x = 0;
    posSpring.v = 0;
    clipSpring.x = 0;
    clipSpring.v = 0;
    finishClose();
  });
}
