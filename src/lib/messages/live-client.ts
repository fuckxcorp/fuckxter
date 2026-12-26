import { dmLiveSocketUrl } from "../api";

export const DM_LIVE_EVENT = "fk:dm-live";

export type DmLiveSignal =
  { type: "sync" } | { type: "message"; from: string; fromId?: string };

/** 私信实时推送客户端：连接 /dm/live，自动指数退避重连，路由切换时自动释放。 */
export function connectLiveMessages(root: HTMLElement): () => void {
  let socket: WebSocket | null = null;
  let reconnectTimer: number | undefined;
  let retryDelay = 500;
  let disposed = false;

  const dispatch = (signal: DmLiveSignal) => {
    root.dispatchEvent(new CustomEvent(DM_LIVE_EVENT, { detail: signal }));
  };

  const reconnect = () => {
    if (disposed || reconnectTimer !== undefined) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  };

  const connect = () => {
    if (disposed) return;
    const next = new WebSocket(dmLiveSocketUrl());
    socket = next;
    next.addEventListener("open", () => {
      retryDelay = 500;
      dispatch({ type: "sync" });
    });
    next.addEventListener("message", (event) => {
      try {
        const signal = JSON.parse(String(event.data)) as DmLiveSignal;
        if (signal.type === "message" && typeof signal.from === "string") {
          dispatch(signal);
        }
      } catch {
        // Ignore malformed payloads and keep the socket open.
      }
    });
    next.addEventListener("close", () => {
      if (socket === next) socket = null;
      reconnect();
    });
    next.addEventListener("error", () => next.close());
  };

  const dispose = () => {
    disposed = true;
    if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
    socket?.close();
    socket = null;
  };

  connect();
  document.addEventListener("astro:before-swap", dispose, { once: true });
  return dispose;
}
