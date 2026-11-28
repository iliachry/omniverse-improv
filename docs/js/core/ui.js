/**
 * Small UI helpers: toasts (aria-live) and dialog wiring (Escape + close buttons).
 */

export function toast(message, action) {
  const region = document.getElementById("toast-region");
  if (!region) return;
  const node = document.createElement("p");
  node.className = "toast";
  node.append(message);
  if (action) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = action.label;
    btn.addEventListener("click", () => { node.remove(); action.run(); });
    node.append(btn);
  }
  region.append(node);
  setTimeout(() => node.remove(), action ? 12000 : 4000);
}

/** Close buttons ([data-close]) and Escape for both modal and non-modal dialogs. */
export function wireDialogs(onClose) {
  document.querySelectorAll("dialog").forEach((dlg) => {
    dlg.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dlg.close()));
    dlg.addEventListener("close", () => onClose?.(dlg.id));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const open = [...document.querySelectorAll("dialog[open]")].pop();
    if (open) { e.preventDefault(); open.close(); }
  });
}
