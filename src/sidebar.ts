import { api, type Overview, type UpdateProgress } from "./api";
import { state } from "./state";
import { $, esc, escAttr, relTime, handleAction, toast } from "./ui";

export function renderSidebar() {
  const o = state.overview;
  const badge = $("#badge");
  if (o && o.pending > 0) {
    badge.textContent = String(o.pending);
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
  const rows: string[] = [];
  if (o) {
    rows.push(`<div class="srow"><span>Next Z-read</span><b>${esc(o.zread_time)}</b></div>`);
    rows.push(`<div class="srow"><span>Last scan</span><b>${esc(relTime(o.last_scan_at))}</b></div>`);
    rows.push(`<div class="srow"><span>Sessions</span><b>${o.session_count}</b></div>`);
    if (!o.evaluators.some((e) => e.found)) {
      rows.push(`<div class="srow warn"><span>Evaluator CLI</span><b>missing</b></div>`);
    }
  }
  $("#side-status").innerHTML = rows.join("");
  $("#side-version").innerHTML = renderVersionRow(o);
  $("#evaluating").hidden = !o?.evaluating;
  $("#btn-xread").textContent = o?.evaluating ? "Cancel X-read" : "Review now (X-read)";
}

const icon = (d: string) => `<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON_DOWNLOAD = icon("M12 4v11M7 10l5 5 5-5M4 19h16");
const ICON_CHECK = icon("M5 12.5l4.5 4.5L19 7");

function iconButton(act: string, label: string, svg: string): string {
  return `<button class="update-btn" data-act="${act}" title="${escAttr(label)}" aria-label="${escAttr(label)}">${svg}</button>`;
}

function progressPct(p: UpdateProgress | null): number | null {
  return p?.total ? Math.min(100, Math.round((p.downloaded / p.total) * 100)) : null;
}

export function setUpdateProgress(progress: UpdateProgress) {
  state.updateProgress = progress;
  const btn = document.getElementById("update-btn");
  if (!btn) return;
  const pct = progressPct(progress);
  btn.classList.toggle("indeterminate", pct == null);
  btn.style.setProperty("--p", `${pct ?? 100}%`);
}

function renderVersionRow(o: Overview | null): string {
  if (!o) return "";
  const version = `<span title="Z Report asks GitHub for the latest release about once a day. The check sends nothing about you or your work.">Version ${esc(o.app_version)}</span>`;
  const target = o.update?.version ?? "";
  if (o.update_ready) {
    return iconButton("restart-app", `Version ${target} is installed — restart to finish`, ICON_CHECK) + version;
  }
  if (state.updateBusy) {
    const pct = progressPct(state.updateProgress);
    return `<span id="update-btn" class="update-btn busy${pct == null ? " indeterminate" : ""}" style="--p:${pct ?? 100}%" title="Downloading version ${escAttr(target)}">${ICON_DOWNLOAD}</span>${version}`;
  }
  if (o.update) {
    return iconButton("install-update", `Download version ${target}`, ICON_DOWNLOAD) + version;
  }
  return `<span class="slot"></span>${version}`;
}

export async function refreshOverview() {
  state.overview = await api.overview();
  renderSidebar();
}

async function handleUpdate(act: string) {
  switch (act) {
    case "install-update": {
      state.updateBusy = true;
      state.updateProgress = null;
      renderSidebar();
      try {
        await api.installUpdate();
        toast("Update installed — restart when you're ready");
      } catch (e) {
        toast(String(e));
      }
      state.updateBusy = false;
      await refreshOverview();
      break;
    }
    case "restart-app":
      await api.restartApp();
      break;
  }
}

export function bindUpdateEvents() {
  $("#side-version").addEventListener("click", handleAction(handleUpdate));
}
