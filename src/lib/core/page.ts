import { i18nReady } from "../i18n";

/**
 * 页面脚本的挂载入口。
 *
 * 按「回调自己 + 当前这一份 DOM」去重，并在执行回调前等待当前语言词典就绪，
 * 确保页面内所有显式 `t(...)` 调用在首帧即可同步返回准确译文。
 */
export function onPageReady(callback: () => void): void {
  let handledBody: Element | null = null;
  const run = () => {
    const body = document.body ?? document.documentElement;
    if (handledBody === body) return;
    handledBody = body;
    void i18nReady().finally(() => {
      if ((document.body ?? document.documentElement) !== body) return;
      callback();
    });
  };

  document.addEventListener("astro:page-load", run);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run, { once: true });
  } else {
    run();
  }
}
