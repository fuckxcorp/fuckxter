interface Spring {
  x: number;
  v: number;
}

// 臨界阻尼彈簧解析步進（ζ = 1）：
// - 絕無過衝回彈（乾脆利落、不 Q 彈）
// - 任意中途打斷／快速開關都保留當下位置與速度平滑反轉（真正的非線性動畫）
// - 任意更新率（60/120/144Hz）皆無條件穩定
function stepSpring(
  state: Spring,
  target: number,
  omega: number,
  dt: number,
): void {
  const dx = state.x - target;
  const exp = Math.exp(-omega * dt);
  const nextX = target + (dx + (state.v + omega * dx) * dt) * exp;
  const nextV = (state.v - omega * (state.v + omega * dx) * dt) * exp;
  state.x = nextX;
  state.v = nextV;
}

function isSettled(
  state: Spring,
  target: number,
  epsPos = 0.25,
  epsVel = 0.5,
): boolean {
  return Math.abs(state.x - target) <= epsPos && Math.abs(state.v) <= epsVel;
}

function parseSlant(menu: HTMLElement): number {
  const raw = getComputedStyle(menu).getPropertyValue("--drawer-slant").trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 92;
}

export function mountAccountMotion(menu: HTMLElement, trigger: HTMLElement) {
  const root = document.documentElement;
  const container = menu.closest<HTMLElement>(".app")!;
  const topbar = container.querySelector<HTMLElement>(".topbar");
  const surface = menu.querySelector<HTMLElement>("[data-role=drawer-surface]");
  const inner = menu.querySelector<HTMLElement>("[data-role=drawer-inner]");
  const closeBtn = menu.querySelector<HTMLElement>("[data-role=account-close]");

  const scrim = document.createElement("div");
  scrim.className = "account-scrim";
  scrim.setAttribute("aria-hidden", "true");
  container.append(scrim);

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const content = [...container.children].filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      child !== scrim &&
      !child.matches(".topbar"),
  );
  const inert = new Map(content.map((element) => [element, element.inert]));

  // 實時物理狀態（以標準化進度 0..1 表達，確保任何視窗寬度與中途打斷皆無跳變）
  const topSpring: Spring = { x: 0, v: 0 };
  const botSpring: Spring = { x: 0, v: 0 };
  const tabSpring: Spring = { x: 0, v: 0 };
  const rowsSpring: Spring = { x: 0, v: 0 };
  const subSpring: Spring = { x: 0, v: 0 };

  let open = false;
  let subOpen = false;
  let rafId = 0;
  let lastTime = 0;
  let panelWidth = 360;
  let slant = 92;
  let triggerWidth = 68;
  let targetTabShift = 0;
  let currentTabShift = 0;
  let activeRows: HTMLElement[] = [];
  let activeHead: HTMLElement | null = null;
  let activeMeta: HTMLElement | null = null;
  let activeSubmenu: HTMLElement | null = null;
  let activeSubItems: HTMLElement[] = [];

  const getTabs = () => topbar?.querySelector<HTMLElement>(".tabs") ?? null;
  const getSearch = () => topbar?.querySelector<HTMLElement>(".search") ?? null;

  const computeTabShift = (width: number): number => {
    const tabs = getTabs();
    if (!tabs) return 0;
    const tabsRect = tabs.getBoundingClientRect();
    const naturalLeft = tabsRect.left + currentTabShift;
    const naturalRight = tabsRect.right + currentTabShift;
    const panelLeft = window.innerWidth - width;
    const desired = Math.max(0, naturalRight - (panelLeft - 18));
    if (desired <= 0) return 0;

    const search = getSearch();
    let maxAllowed = Math.max(0, naturalLeft - 14);
    if (search) {
      const searchRect = search.getBoundingClientRect();
      const sameRow =
        tabsRect.bottom > searchRect.top + 4 &&
        tabsRect.top < searchRect.bottom - 4;
      if (sameRow) {
        maxAllowed = Math.max(0, naturalLeft - searchRect.right - 14);
      }
    }
    return Math.min(desired, maxAllowed);
  };

  const refreshMetrics = () => {
    panelWidth = menu.offsetWidth || Math.min(360, window.innerWidth * 0.86);
    slant = parseSlant(menu);
    triggerWidth = trigger.offsetWidth || 68;

    activeHead =
      inner?.querySelector<HTMLElement>(".menu-user:not([hidden])") ??
      inner?.querySelector<HTMLElement>(".menu-guest-head") ??
      null;
    activeMeta =
      activeHead?.querySelector<HTMLElement>(".menu-user-meta, .menu-title") ??
      null;
    activeRows = inner
      ? [
          ...inner.querySelectorAll<HTMLElement>(
            ":scope > .menu-item, :scope > .menu-row > .menu-item, :scope > [data-role] > .menu-item, :scope > [data-role] > .menu-sep",
          ),
        ].filter((element) => !element.closest("[hidden]"))
      : [];

    if (!inner) return;
    const height = Math.max(1, menu.clientHeight || window.innerHeight);
    const menuRect = menu.getBoundingClientRect();
    const indentItems = inner.querySelectorAll<HTMLElement>(
      ":scope > .menu-item, :scope > .menu-row, :scope > [data-role] > .menu-item, :scope > [data-role] > .menu-sep",
    );
    for (const item of indentItems) {
      if (item.closest("[hidden]")) continue;
      const rect = item.getBoundingClientRect();
      const y = Math.max(0, rect.bottom - menuRect.top);
      const edgeX = (y / height) * slant;
      item.style.setProperty("--row-slant-pad", `${Math.round(edgeX) + 18}px`);
    }
    if (activeHead) {
      const headerHeight = activeHead.offsetHeight || 56;
      const avatarSlant = Math.max(
        4,
        Math.round((headerHeight / height) * slant),
      );
      menu.style.setProperty("--avatar-slant", `${avatarSlant}px`);
    }
  };

  const renderFrame = () => {
    const avatarRestX = Math.max(0, panelWidth - triggerWidth);
    const pTop = Math.max(0, Math.min(1, topSpring.x));
    const pBot = Math.max(0, Math.min(1, botSpring.x));
    const pTab = Math.max(0, Math.min(1, tabSpring.x));
    const pRows = Math.max(0, Math.min(1, rowsSpring.x));

    // topX 與 botX 完整收合至 panelWidth（寬度真正歸 0 貼入右緣），不會在結尾留下長方條
    const topX = panelWidth * (1 - pTop);
    const rawBotX = panelWidth - (panelWidth - slant) * pBot;
    const botX = Math.min(panelWidth, Math.max(topX, rawBotX));

    if (surface) {
      surface.style.clipPath = `polygon(${topX.toFixed(2)}px 0, 100% 0, 100% 100%, ${botX.toFixed(2)}px 100%)`;
      surface.style.opacity = pTop <= 0.002 ? "0" : "1";
    }

    // 頭像在抵達右上原位（avatarRestX）時與頂欄按鈕無縫交接，其餘收尾寬度由面板直接收進右緣
    const handoffToTrigger = topX >= avatarRestX - 1;
    trigger.style.opacity = handoffToTrigger ? "" : "0";

    if (activeHead) {
      const headX = Math.min(avatarRestX, topX);
      activeHead.style.transform = `translate3d(${headX.toFixed(2)}px, 0, 0)`;
      activeHead.style.opacity = handoffToTrigger ? "0" : "1";
    }

    if (activeMeta) {
      const metaProgress = Math.max(0, Math.min(1, (pTop - 0.28) / 0.52));
      activeMeta.style.opacity = metaProgress.toFixed(3);
      activeMeta.style.transform = `translate3d(${((1 - metaProgress) * 12).toFixed(2)}px, 0, 0)`;
    }

    if (closeBtn) {
      const closeProgress = Math.max(0, Math.min(1, (pTop - 0.45) / 0.45));
      closeBtn.style.opacity = closeProgress.toFixed(3);
    }

    // 三個 Tab 同步非線性讓位（且嚴格不壓到搜尋框）
    const tabs = getTabs();
    if (tabs) {
      currentTabShift = targetTabShift * pTab;
      tabs.style.transform =
        currentTabShift > 0.05
          ? `translate3d(${(-currentTabShift).toFixed(2)}px, 0, 0)`
          : "";
    }

    // 菜單列沿著梯形依序乾脆進入／同步收回
    const count = Math.max(1, activeRows.length);
    for (let i = 0; i < activeRows.length; i += 1) {
      const row = activeRows[i];
      const delay = open ? (i / count) * 0.28 : 0;
      const local = Math.max(
        0,
        Math.min(1, (pRows - delay) / Math.max(0.15, 1 - delay)),
      );
      row.style.opacity = local.toFixed(3);
      row.style.transform =
        local < 0.999
          ? `translate3d(${((1 - local) * 16).toFixed(2)}px, 0, 0)`
          : "";
    }

    // 斜切子菜單同步以非線性物理引擎由主菜單斜邊順勢滑出／收回
    if (activeSubmenu) {
      const pSub = Math.max(0, Math.min(1, subSpring.x));
      const mobile = window.innerWidth <= 640;
      const subAlpha = Math.min(1, pSub * 1.45);
      activeSubmenu.style.opacity = subAlpha.toFixed(3);
      activeSubmenu.style.transform =
        pSub < 0.999
          ? mobile
            ? `translate3d(0, ${((1 - pSub) * -10).toFixed(2)}px, 0)`
            : `translate3d(${((1 - pSub) * 32).toFixed(2)}px, 0, 0)`
          : "";

      const subCount = Math.max(1, activeSubItems.length);
      for (let i = 0; i < activeSubItems.length; i += 1) {
        const item = activeSubItems[i];
        const delay = subOpen ? (i / subCount) * 0.24 : 0;
        const local = Math.max(
          0,
          Math.min(1, (pSub - delay) / Math.max(0.18, 1 - delay)),
        );
        item.style.opacity = local.toFixed(3);
        item.style.transform =
          local < 0.999
            ? `translate3d(${((1 - local) * 12).toFixed(2)}px, 0, 0)`
            : "";
      }
    }
  };

  const tick = (now: number) => {
    const dt = lastTime
      ? Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000))
      : 1 / 60;
    lastTime = now;

    const target = open ? 1 : 0;
    const subTarget = subOpen ? 1 : 0;
    // 打開：頂邊迅猛(19)、底邊更快煞停(27) → 先方形後梯形；收起：頂邊更快(26)先收成方形並俐落收回
    stepSpring(topSpring, target, open ? 19 : 26, dt);
    stepSpring(botSpring, target, open ? 27 : 18, dt);
    stepSpring(tabSpring, target, open ? 19 : 24, dt);
    stepSpring(rowsSpring, target, open ? 17 : 28, dt);
    if (activeSubmenu) {
      stepSpring(subSpring, subTarget, subOpen ? 21 : 27, dt);
    }

    renderFrame();

    const subDone =
      !activeSubmenu || isSettled(subSpring, subTarget, 0.002, 0.01);

    const done =
      isSettled(topSpring, target, 0.002, 0.01) &&
      isSettled(botSpring, target, 0.002, 0.01) &&
      isSettled(tabSpring, target, 0.002, 0.01) &&
      isSettled(rowsSpring, target, 0.002, 0.01) &&
      subDone;

    if (done) {
      topSpring.x = target;
      topSpring.v = 0;
      botSpring.x = target;
      botSpring.v = 0;
      tabSpring.x = target;
      tabSpring.v = 0;
      rowsSpring.x = target;
      rowsSpring.v = 0;
      if (activeSubmenu) {
        subSpring.x = subTarget;
        subSpring.v = 0;
      }
      renderFrame();
      rafId = 0;
      lastTime = 0;
      return;
    }

    rafId = requestAnimationFrame(tick);
  };

  const ensureRunning = () => {
    if (rafId) return;
    lastTime = 0;
    rafId = requestAnimationFrame(tick);
  };

  const setOpen = (value: boolean) => {
    if (open === value) return;
    open = value;

    menu.inert = !value;
    root.classList.toggle("menu-open", value);
    scrim.classList.toggle("is-open", value);
    content.forEach((element) => {
      element.inert = value || inert.get(element)!;
    });

    if (value) {
      refreshMetrics();
      targetTabShift = computeTabShift(panelWidth);
    }

    if (reduced.matches) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      const target = value ? 1 : 0;
      topSpring.x = target;
      topSpring.v = 0;
      botSpring.x = target;
      botSpring.v = 0;
      tabSpring.x = target;
      tabSpring.v = 0;
      rowsSpring.x = target;
      rowsSpring.v = 0;
      renderFrame();
      return;
    }

    // 立即寫入起始幀（避免首幀閃現已展開態），再啟動連續物理步進
    renderFrame();
    ensureRunning();
  };

  const syncSubmenuSlant = (panel: HTMLElement) => {
    if (window.innerWidth <= 640) {
      panel.style.removeProperty("right");
      panel.style.removeProperty("--sub-slant");
      for (const item of panel.querySelectorAll<HTMLElement>(
        ":scope > .menu-item",
      )) {
        item.style.removeProperty("--sub-left");
        item.style.removeProperty("--sub-right");
      }
      return;
    }

    const menuHeight = Math.max(1, menu.clientHeight || window.innerHeight);
    const slope = slant / menuHeight;
    const panelRect = panel.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const subHeight = Math.max(1, panel.offsetHeight || panelRect.height);
    const subSlant = subHeight * slope;
    const yTop = Math.max(0, panelRect.top - menuRect.top);
    const drawerEdgeAtTop = yTop * slope;
    const gap = 14;
    // 子菜單右上頂點距主梯形左斜邊保持恆定 gap，左右兩邊斜率均為 slope
    const boxRightFromMenuLeft = drawerEdgeAtTop - gap + subSlant;
    const rightOffset = Math.max(8, panelWidth - boxRightFromMenuLeft);

    panel.style.setProperty("--sub-slant", `${subSlant.toFixed(2)}px`);
    panel.style.right = `${rightOffset.toFixed(1)}px`;

    const items = panel.querySelectorAll<HTMLElement>(":scope > .menu-item");
    for (const item of items) {
      const yBottom = item.offsetTop + item.offsetHeight;
      const yTopRow = item.offsetTop;
      const leftEdge = yBottom * slope;
      const rightEdge = Math.max(0, (subHeight - yTopRow) * slope);
      item.style.setProperty("--sub-left", `${Math.round(leftEdge) + 14}px`);
      item.style.setProperty("--sub-right", `${Math.round(rightEdge) + 14}px`);
    }
  };

  const setSubmenuOpen = (panel: HTMLElement, value: boolean) => {
    panel.inert = !value;
    if (activeSubmenu !== panel) {
      activeSubmenu = panel;
      activeSubItems = [
        ...panel.querySelectorAll<HTMLElement>(":scope > .menu-item"),
      ];
      subSpring.x = value ? 0 : 1;
      subSpring.v = 0;
    }
    subOpen = value;
    if (value) {
      refreshMetrics();
      syncSubmenuSlant(panel);
    }
    if (reduced.matches) {
      subSpring.x = value ? 1 : 0;
      subSpring.v = 0;
      renderFrame();
      return;
    }
    renderFrame();
    ensureRunning();
  };

  const onResize = () => {
    if (!open && topSpring.x <= 0.001) return;
    refreshMetrics();
    for (const sub of menu.querySelectorAll<HTMLElement>(".submenu")) {
      if (!sub.hidden) syncSubmenuSlant(sub);
    }
    targetTabShift = computeTabShift(panelWidth);
    renderFrame();
  };
  window.addEventListener("resize", onResize);

  const visibility = () => {
    if (document.hidden && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
      lastTime = 0;
    } else if (
      !document.hidden &&
      (open || topSpring.x > 0.002 || subOpen || subSpring.x > 0.002)
    ) {
      ensureRunning();
    }
  };
  document.addEventListener("visibilitychange", visibility);

  return {
    setOpen,
    setSubmenuOpen,
    dispose: () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", visibility);
      root.classList.remove("menu-open");
      const tabs = getTabs();
      if (tabs) tabs.style.transform = "";
      trigger.style.opacity = "";
      trigger.style.transform = "";
      inert.forEach((value, element) => {
        element.inert = value;
      });
      scrim.remove();
    },
  };
}
