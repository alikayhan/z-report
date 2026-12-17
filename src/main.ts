import { listen } from "@tauri-apps/api/event";
import { inTauri } from "./api";
import { state, type View } from "./state";
import { applyProgress, bindUpdateEvents, progressPct, refreshOverview, renderSidebar } from "./sidebar";
import { bindKeyboardEvents, bindReviewEvents, loadReview, refreshAll, renderReview } from "./review";
import { bindJournalEvents, loadJournal, renderJournal } from "./journal";
import { bindExportEvents, loadExport, renderExport } from "./export";
import { bindSettingsEvents, loadSettings, renderSettings } from "./settings";
import "./styles.css";

function render() {
  switch (state.view) {
    case "review":
      renderReview();
      break;
    case "journal":
      renderJournal();
      break;
    case "export":
      renderExport();
      break;
    case "settings":
      renderSettings();
      break;
  }
}

async function loadView(view: View) {
  if (view === "review") await loadReview();
  if (view === "journal") await loadJournal();
  if (view === "export") await loadExport();
  if (view === "settings") await loadSettings();
}

async function switchView(view: View) {
  state.view = view;
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  document.querySelectorAll<HTMLElement>(".view").forEach((v) => {
    v.classList.toggle("active", v.id === "view-" + view);
  });
  await loadView(view);
  render();
}

function bindSidebarEvents() {
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((b) => {
    b.addEventListener("click", () => void switchView(b.dataset.view as View));
  });
  bindUpdateEvents();
}

async function bindBackendEvents() {
  if (inTauri) {
    await listen("zr:refresh", async () => {
      if (state.view === "review") await refreshAll();
      else await Promise.all([refreshOverview(), loadView(state.view)]);
      render();
    });
    await listen<boolean>("zr:evaluating", (e) => {
      if (state.overview) state.overview.evaluating = e.payload;
      renderSidebar();
    });
    await listen<{ downloaded: number; total: number | null }>("zr:update-progress", (e) => {
      state.updateProgress = e.payload;
      const btn = document.getElementById("update-btn");
      if (btn) applyProgress(btn, progressPct(e.payload));
    });
  }
}

async function boot() {
  bindSidebarEvents();
  bindReviewEvents();
  bindJournalEvents();
  bindExportEvents();
  bindKeyboardEvents();
  bindSettingsEvents();
  await bindBackendEvents();

  await refreshAll();
  const hash = location.hash.slice(1);
  if (hash === "journal" || hash === "export" || hash === "settings") {
    await switchView(hash);
  } else {
    render();
  }
  window.setInterval(refreshOverview, 60_000);
}

void boot();
