import { agentsLabel, api, levelLabel, type Candidate } from "./api";
import { state } from "./state";
import { refreshOverview, renderSidebar } from "./sidebar";
import {
  $, dayHeading, daySpan, esc, escAttr, handleAction, metaLine, meter, outcomeRow,
  plural, prLinksRow, reduceMotion, repoName, sessionCodes, shortDay, toast,
} from "./ui";

function renderQueue() {
  const rowsEl = $("#rows");
  let html = "";
  if (state.lastError) {
    html += `<div class="error-note">${esc(state.lastError)}</div>`;
  }
  const byDay = new Map<string, Candidate[]>();
  for (const c of state.pending) {
    const candidates = byDay.get(c.day);
    if (candidates) candidates.push(c);
    else byDay.set(c.day, [c]);
  }
  for (const [day, cands] of [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]))) {
    html += `<div class="day-head">${esc(dayHeading(day))}</div>`;
    for (const c of cands) {
      const meta = metaLine(repoName(c.repo), plural(c.session_ids.length, "session"), agentsLabel(c.agents));
      html += `<div class="row ${c.id === state.selId ? "active" : ""}" data-id="${escAttr(c.id)}" tabindex="0">
        <input type="checkbox" data-sel="${escAttr(c.id)}" title="Select for merge" ${state.selection.has(c.id) ? "checked" : ""}>
        <div><div class="row-title">${esc(c.title)}</div><div class="row-meta">${esc(meta)}</div></div>
      </div>`;
    }
  }
  rowsEl.innerHTML = html;
  rowsEl.classList.toggle("selecting", state.selection.size > 0);
  $("#queue-count").textContent = `Queue · ${state.pending.length} open`;

  const drawer = $("#drawer");
  drawer.hidden = state.discarded.length === 0;
  drawer.innerHTML = state.discarded.length
    ? `<button class="drawer-toggle" data-act="toggle-drawer">${state.drawerOpen ? "▾" : "▸"} Discarded (${state.discarded.length})</button>` +
      (state.drawerOpen
        ? state.discarded
            .map(
              (d) => `<div class="discarded-row"><span>${esc(d.title)}</span><button class="key-dark" data-restore="${escAttr(d.id)}">Restore</button></div>`
            )
            .join("")
        : "")
    : "";

  updateMergeBar();
}

function updateMergeBar() {
  const bar = $("#merge-bar");
  bar.hidden = state.selection.size < 2;
  if (!bar.hidden) $("#merge-count").textContent = `${state.selection.size} selected`;
}

/* ---------- review: receipt ---------- */

function barcode(): string {
  const widths = [2, 1, 3, 1, 2, 4, 1, 2, 1, 3, 2, 1, 4, 2, 1, 3, 1, 2, 4, 1, 2, 3, 1, 2, 4, 1, 2, 3, 1];
  let x = 0;
  let rects = "";
  for (const w of widths) {
    rects += `<rect x="${x}" y="0" width="${w}" height="22" fill="currentColor"/>`;
    x += w + 2;
  }
  return `<svg viewBox="0 0 ${x} 22" preserveAspectRatio="none" aria-hidden="true">${rects}</svg>`;
}

const BARCODE = barcode();

function relatedRow(c: Candidate): string {
  const r = c.related;
  if (!r) return "";
  const merge =
    r.kind === "continuation" ? `<button class="key-ink violet" data-act="merge-related">Merge</button>` : "";
  const lead =
    r.kind === "continuation"
      ? `Looks like a continuation of <b>${esc(r.target_title)}</b> from ${esc(shortDay(r.target_day))}.`
      : `Already in your journal as <b>${esc(r.target_title)}</b> on ${esc(shortDay(r.target_day))}.`;
  return `<div class="related">
    <span class="related-text">${lead}</span>
    <span class="related-actions">${merge}<button class="key-ink" data-act="dismiss-related">Dismiss</button></span>
  </div>`;
}

function confidenceCaution(conf: number): string {
  if (conf < 0.5) return "This may not be a distinct achievement — it was pieced together from thin evidence.";
  if (conf < 0.75) return "Z Report isn't fully sure it read this work correctly — double-check the details before approving.";
  return "";
}

function selected(): Candidate | undefined {
  return state.pending.find((c) => c.id === state.selId);
}

const editing = () => state.draft !== null;

function stopEditing() {
  state.draft = null;
  syncReviewSelection();
}

function selectCard(id: string) {
  if (state.selId === id) return;
  state.selId = id;
  stopEditing();
  const rows = $("#rows");
  rows.querySelector(".row.active")?.classList.remove("active");
  rows.querySelector(`.row[data-id="${CSS.escape(id)}"]`)?.classList.add("active");
  renderReceipt();
}

function startEdit() {
  const c = selected();
  if (!c) return;
  state.draft = { ...c, outcomes: [...c.outcomes] };
  renderReceipt();
  ($("#edit-title") as HTMLInputElement).focus();
}

function renderReceipt() {
  const scroll = $("#receipt-scroll");
  const bar = $("#actionbar");
  const c = selected();

  if (state.draft) {
    renderEditableReceipt(state.draft, scroll, bar);
  } else if (!c) {
    renderEmptyReceipt(scroll, bar);
  } else {
    renderCandidateReceipt(c, scroll, bar);
  }
}

function renderEmptyReceipt(scroll: HTMLElement, bar: HTMLElement) {
  const o = state.overview;
  $("#crumb").textContent = "Queue clear";
  scroll.innerHTML = `<div class="counter-empty">
    <span class="glyph">· · · Z · · ·</span>
    <p>The till is quiet. ${
      o && o.session_count > 0
        ? `Your next Z-read closes the day at ${esc(o.zread_time)}.`
        : "Work with Claude Code or Codex as usual — achievements appear here after the daily Z-read."
    }</p>
  </div>`;
  bar.innerHTML = "";
}

function receiptSub(c: Candidate): string {
  return metaLine(daySpan(c.day, c.day_end), plural(c.session_ids.length, "session"), agentsLabel(c.agents));
}

function renderEditableReceipt(c: Candidate, scroll: HTMLElement, bar: HTMLElement) {
  const sub = receiptSub(c);
  const outcomes = c.outcomes;
  scroll.innerHTML = `<article class="receipt"><div class="tear top"></div><div class="paper">
    <div class="r-store">${esc(repoName(c.repo))}</div>
    <div class="r-sub">${esc(sub)} · editing</div>
    <hr class="dash">
    <input class="edit-field title" id="edit-title" value="${escAttr(c.title)}" maxlength="120">
    <div style="height:9px"></div>
    <textarea class="edit-field" id="edit-body">${esc(c.contribution)}</textarea>
    <hr class="dash">
    ${
      outcomes.length
        ? outcomes
            .map((o, i) => outcomeRow(o, `<button class="o-remove" data-rm="${i}" title="Remove this claim">✕</button>`))
            .join("")
        : `<div class="uncertainties">No outcome claims.</div>`
    }
  </div><div class="tear"></div></article>`;
  bar.innerHTML = `
    <button class="keycap violet" data-act="save-edit">Save</button>
    <button class="keycap" data-act="cancel-edit">Cancel <span class="hint">esc</span></button>`;
}

function renderCandidateReceipt(c: Candidate, scroll: HTMLElement, bar: HTMLElement) {
  const span = daySpan(c.day, c.day_end);
  const sub = receiptSub(c);
  const idx = state.pending.findIndex((candidate) => candidate.id === c.id);
  $("#crumb").textContent = `Card ${idx + 1} of ${state.pending.length} · ${span}`;

  const notes = [confidenceCaution(c.confidence), ...c.uncertainties].filter(Boolean);
  const uncertainties = notes.length
    ? `<div class="uncertainties">${notes.map(esc).join("<br>")}</div>`
    : "";

  scroll.innerHTML = `<article class="receipt" id="receipt">
    <div class="tear top"></div>
    <div class="paper">
      <div class="r-store">${esc(repoName(c.repo))}</div>
      <div class="r-sub">${esc(sub)}</div>
      <hr class="dash">
      <h2 class="r-title">${esc(c.title)}</h2>
      <p class="r-body">${esc(c.contribution)}</p>
      ${relatedRow(c)}
      <hr class="dash">
      ${c.outcomes.map((o) => outcomeRow(o)).join("")}
      ${uncertainties}
      ${prLinksRow(c.pr_links)}
      <hr class="dash">
      <div class="r-total">
        <span>${plural(c.outcomes.length, "outcome")}</span>
        <span class="sum">${meter(c.evidence_level)} ${esc(levelLabel(c.evidence_level))}</span>
      </div>
      <div class="r-code">${BARCODE}<span>${esc(sessionCodes(c.session_ids))}</span></div>
    </div>
    <div class="tear"></div>
  </article>`;

  bar.innerHTML = `
    <button class="keycap violet" data-act="approve">Approve <span class="hint">A</span></button>
    <button class="keycap" data-act="edit">Edit <span class="hint">E</span></button>
    <button class="keycap dark" data-act="discard">Discard <span class="hint">X</span></button>`;
}

export function renderReview() {
  renderQueue();
  // Background refreshes must not rebuild a live input or move its caret.
  if (!editing() || !document.getElementById("edit-title")) renderReceipt();
}

function stampReceipt(label: string, red: boolean, after: () => void) {
  const receipt = document.getElementById("receipt");
  if (!receipt || reduceMotion()) {
    after();
    return;
  }
  const overlay = document.createElement("div");
  overlay.className = "stamp-overlay";
  overlay.innerHTML = `<span class="seal ${red ? "red" : ""}">${label}</span>`;
  receipt.appendChild(overlay);
  window.setTimeout(after, 780);
}

function nextAfter(id: string): string | null {
  const i = state.pending.findIndex((c) => c.id === id);
  return state.pending[i + 1]?.id ?? state.pending[i - 1]?.id ?? null;
}

function resolveSelected(label: string, red: boolean, act: (candidate: Candidate) => Promise<void>, msg: string) {
  const c = selected();
  if (!c || editing()) return;
  const next = nextAfter(c.id);
  stampReceipt(label, red, async () => {
    try {
      await act(c);
    } catch (error) {
      await refreshAll();
      renderReview();
      toast(String(error));
      return;
    }
    state.selId = next;
    await refreshAll();
    renderReview();
    toast(msg);
  });
}

const approveSelected = () =>
  resolveSelected(
    "APPROVED",
    false,
    (c) => api.approve(c.id, false, c.revision),
    "Approved — filed to your journal",
  );

const discardSelected = () =>
  resolveSelected("DISCARDED", true, (c) => api.discard(c.id, c.revision), "Discarded — restore it from the drawer below the queue");

async function mergeCards(ids: string[]) {
  const newId = await api.merge(ids, ids.map(id => state.pending.find(c => c.id === id)!.revision));
  state.selection.clear();
  stopEditing();
  await refreshAll();
  state.selId = newId;
  renderReview();
  toast("Merged into one card — the summary is being rewritten in the background");
}

async function handleAct(act: string) {
  const c = selected();
  switch (act) {
    case "approve":
      await approveSelected();
      break;
    case "discard":
      await discardSelected();
      break;
    case "edit":
      startEdit();
      break;
    case "cancel-edit":
      stopEditing();
      renderReceipt();
      break;
    case "save-edit": {
      const draft = state.draft;
      if (!draft) break;
      const title = ($("#edit-title") as HTMLInputElement).value.trim();
      const contribution = ($("#edit-body") as HTMLTextAreaElement).value.trim();
      if (!title) {
        toast("Enter a title before saving");
        return;
      }
      // Use the revision the user started with, even after a refresh.
      await api.updateCandidate(draft.id, title, contribution, draft.outcomes, draft.revision);
      stopEditing();
      await refreshAll();
      renderReview();
      break;
    }
    case "merge-related":
      if (c?.related) await mergeCards([c.related.target_id, c.id]);
      break;
    case "dismiss-related":
      if (!c) break;
      await api.dismissRelated(c.id);
      await refreshAll();
      renderReview();
      toast("Suggestion dismissed — it stays dismissed for these sessions");
      break;
  }
}

export async function loadReview() {
  const [pending, discarded] = await Promise.all([
    api.candidates("pending"),
    api.candidates("discarded"),
  ]);
  state.pending = pending;
  state.discarded = discarded;
  syncReviewSelection();
}

export async function refreshAll() {
  await Promise.all([refreshOverview(), loadReview()]);
}

function syncReviewSelection() {
  state.selection = new Set([...state.selection].filter((id) => state.pending.some((c) => c.id === id)));
  if (!editing() && !state.pending.some((c) => c.id === state.selId)) {
    state.selId = state.pending[0]?.id ?? null;
  }
}

export function bindReviewEvents() {
  $("#rows").addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-sel]")) return;
    const row = target.closest<HTMLElement>("[data-id]");
    if (row) selectCard(row.dataset.id!);
  });
  $("#rows").addEventListener("change", (e) => {
    const box = (e.target as HTMLElement).closest<HTMLInputElement>("[data-sel]");
    if (!box) return;
    const id = box.dataset.sel!;
    if (state.selection.has(id)) state.selection.delete(id);
    else state.selection.add(id);
    $("#rows").classList.toggle("selecting", state.selection.size > 0);
    updateMergeBar();
  });

  $("#drawer").addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-act='toggle-drawer']")) {
      state.drawerOpen = !state.drawerOpen;
      renderQueue();
      return;
    }
    const restore = target.closest<HTMLElement>("[data-restore]");
    if (restore) {
      const id = restore.dataset.restore!;
      await api.restore(id, state.discarded.find(c => c.id === id)!.revision);
      stopEditing();
      await refreshAll();
      state.selId = id;
      renderReview();
      toast("Restored to the queue");
    }
  });

  const handleActionEvent = handleAction(handleAct);
  $("#actionbar").addEventListener("click", handleActionEvent);
  $("#receipt-scroll").addEventListener("input", (event) => {
    const field = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (!state.draft) return;
    if (field.id === "edit-title") state.draft.title = field.value;
    if (field.id === "edit-body") state.draft.contribution = field.value;
  });
  $("#receipt-scroll").addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const rm = target.closest<HTMLElement>("[data-rm]");
    if (rm && state.draft) {
      state.draft.outcomes.splice(Number(rm.dataset.rm), 1);
      renderReceipt();
      return;
    }
    handleActionEvent(e);
  });

  $("#btn-merge").addEventListener("click", async () => {
    const ids = [...state.selection];
    if (ids.length >= 2) await mergeCards(ids);
  });
  $("#btn-merge-cancel").addEventListener("click", () => {
    state.selection.clear();
    renderQueue();
  });

  $("#btn-xread").addEventListener("click", async () => {
    state.lastError = "";
    try {
      if (state.overview?.evaluating) await api.cancelXread();
      else {
        await api.runXread();
        if (state.overview) state.overview.evaluating = true;
      }
      renderSidebar();
    } catch (e) {
      state.lastError = String(e);
      renderQueue();
    }
  });
}

export function bindKeyboardEvents() {
  document.addEventListener("keydown", (e) => {
    if (state.view !== "review") return;
    if (e.key === "Escape" && editing()) {
      stopEditing();
      renderReceipt();
      return;
    }
    if ((e.target as HTMLElement).matches("input, textarea")) return;
    if (editing()) return;
    const delta = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
    if (delta !== 0) {
      const i = state.pending.findIndex((c) => c.id === state.selId);
      const next = state.pending[Math.min(Math.max(i + delta, 0), state.pending.length - 1)];
      if (next) selectCard(next.id);
      e.preventDefault();
      return;
    }
    if (e.key === "a") approveSelected();
    else if (e.key === "x") discardSelected();
    else if (e.key === "e" && !editing()) startEdit();
  });
}
