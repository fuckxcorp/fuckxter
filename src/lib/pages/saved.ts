import { navigate } from "astro:transitions/client";
import { hydrateSession } from "../accounts/auth";
import { onPageReady } from "../core/page";
import { mountSavedSettings } from "../settings/saved";

onPageReady(() => {
  const root = document.querySelector<HTMLElement>("[data-saved]");
  if (!root || root.dataset.savedMounted === "true") return;
  root.dataset.savedMounted = "true";

  void hydrateSession().then((account) => {
    if (!account) {
      void navigate("/");
      return;
    }
    root
      .querySelector<HTMLButtonElement>("[data-role=back]")!
      .addEventListener("click", () =>
        history.length > 1 ? history.back() : (location.href = "/"),
      );
    mountSavedSettings(root);
  });
});
