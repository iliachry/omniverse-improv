/**
 * USD hierarchy outliner: an ARIA tree (role=tree/treeitem/group) with roving focus.
 * Only the first level under the stage root starts expanded (progressive disclosure);
 * selecting a prim in the viewport expands its ancestors. Keyboard: Up/Down move,
 * Right expands / enters, Left collapses / goes to parent, Enter or Space selects.
 */

import { appState } from "../state.js";
import { selectPrim } from "./inspector.js";


function renderNode(node, depth) {
  const li = document.createElement("li");
  li.setAttribute("role", "treeitem");
  li.dataset.path = node.path;
  li.tabIndex = -1;
  li.setAttribute("aria-selected", "false");

  const row = document.createElement("span");
  row.className = "tree-row";
  const caret = document.createElement("span");
  caret.className = "tree-caret";
  caret.setAttribute("aria-hidden", "true");
  const name = document.createElement("span");
  name.textContent = node.name;
  const type = document.createElement("span");
  type.className = "tree-type";
  type.textContent = node.hasRigidBody ? `${node.type} · physics` : node.type;
  row.append(caret, name, type);
  li.append(row);

  const kids = node.children || [];
  if (kids.length) {
    const ul = document.createElement("ul");
    ul.setAttribute("role", "group");
    kids.forEach((c) => ul.append(renderNode(c, depth + 1)));
    li.append(ul);
    setExpanded(li, depth < 1);
  }
  return li;
}

function setExpanded(li, open) {
  if (!li.querySelector(":scope > ul")) return;
  li.setAttribute("aria-expanded", String(open));
  li.querySelector(":scope > ul").hidden = !open;
  li.querySelector(":scope > .tree-row > .tree-caret").textContent = open ? "▾" : "▸";
}

function visibleItems() {
  return [...document.querySelectorAll('#outliner-tree [role="treeitem"]')].filter((li) => li.offsetParent !== null);
}

function focusItem(li) {
  if (!li) return;
  document.querySelectorAll('#outliner-tree [role="treeitem"][tabindex="0"]').forEach((x) => (x.tabIndex = -1));
  li.tabIndex = 0;
  li.focus();
}

function activate(li) {
  const path = li.dataset.path;
  if (appState.scenePrims.has(path)) selectPrim(path);
  else if (li.hasAttribute("aria-expanded")) setExpanded(li, li.getAttribute("aria-expanded") !== "true");
  focusItem(li);
}

export function populateOutliner(hierarchy) {
  const tree = document.getElementById("outliner-tree");
  if (!tree || !hierarchy) return;
  tree.replaceChildren();
  // Skip the pseudo-root "/" so the tree starts at the stage's root prims.
  (hierarchy.path === "/" ? hierarchy.children : [hierarchy]).forEach((n) => tree.append(renderNode(n, 0)));
  const first = tree.querySelector('[role="treeitem"]');
  if (first) first.tabIndex = 0;

  tree.onclick = (e) => {
    const li = e.target.closest('[role="treeitem"]');
    if (!li) return;
    if (e.target.classList.contains("tree-caret")) setExpanded(li, li.getAttribute("aria-expanded") !== "true");
    else activate(li);
  };
  tree.onkeydown = (e) => {
    const li = e.target.closest('[role="treeitem"]');
    if (!li) return;
    const items = visibleItems();
    const i = items.indexOf(li);
    const expanded = li.getAttribute("aria-expanded");
    if (e.key === "ArrowDown") focusItem(items[i + 1]);
    else if (e.key === "ArrowUp") focusItem(items[i - 1]);
    else if (e.key === "ArrowRight") {
      if (expanded === "false") setExpanded(li, true);
      else if (expanded === "true") focusItem(items[i + 1]);
    } else if (e.key === "ArrowLeft") {
      if (expanded === "true") setExpanded(li, false);
      else focusItem(li.parentElement.closest('[role="treeitem"]'));
    } else if (e.key === "Enter" || e.key === " ") activate(li);
    else return;
    e.preventDefault();
  };
}

/** Expand every ancestor of `path` and scroll it into view (called on viewport picks). */
export function revealInOutliner(path) {
  const li = document.querySelector(`#outliner-tree [data-path="${CSS.escape(path)}"]`);
  if (!li) return;
  for (let p = li.parentElement.closest('[role="treeitem"]'); p; p = p.parentElement.closest('[role="treeitem"]')) setExpanded(p, true);
  li.scrollIntoView({ block: "nearest" });
}

export function filterOutliner(query) {
  const q = query.toLowerCase().trim();
  document.querySelectorAll('#outliner-tree [role="treeitem"]').forEach((li) => {
    const own = li.dataset.path.toLowerCase();
    const match = !q || own.includes(q) || [...li.querySelectorAll('[role="treeitem"]')].some((d) => d.dataset.path.toLowerCase().includes(q));
    li.hidden = !match;
    if (q && match) setExpanded(li, true);
  });
}


