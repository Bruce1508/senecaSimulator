// Runs before the page's module. Without scripts the page shows its notice instead of Play; if the module never starts (blocked, missing, or a browser too old for it), the page says so.
document.documentElement.dataset.scripts = "on";
addEventListener(
  "error",
  (event) => {
    if (document.documentElement.dataset.started === "true") return;
    if (event.target instanceof HTMLElement && !(event.target instanceof HTMLScriptElement)) return;
    document.body.dataset.state = "error";
    document.getElementById("again").addEventListener("click", () => location.reload());
  },
  true,
);
