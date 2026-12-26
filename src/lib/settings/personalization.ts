export function mountPersonalizationSettings(root: HTMLElement): void {
  const layout = root.querySelector<HTMLSelectElement>(
    "[data-role=layout-setting]",
  )!;
  const theme = root.querySelector<HTMLSelectElement>(
    "[data-role=theme-setting]",
  )!;
  const columns = localStorage.getItem("fk_columns") ?? "auto";
  layout.value = ["auto", "1", "2", "3"].includes(columns) ? columns : "auto";
  theme.value = localStorage.getItem("theme") ?? "auto";
  layout.addEventListener("change", () =>
    localStorage.setItem("fk_columns", layout.value),
  );
  theme.addEventListener("change", () => {
    try {
      localStorage.setItem("theme", theme.value);
    } catch {}
    document.dispatchEvent(
      new CustomEvent("fuckxter:theme-update", {
        detail: { theme: theme.value },
      }),
    );
  });
}
