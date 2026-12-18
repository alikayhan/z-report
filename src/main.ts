import { listen } from "@tauri-apps/api/event";
import { inTauri, type UpdateProgress } from "./api";
import { state, type View } from "./state";
import { bindUpdateEvents, refreshOverview, renderSidebar, setUpdateProgress } from "./sidebar";
import { bindKeyboardEvents, bindReviewEvents, loadReview, refreshAll, renderReview } from "./review";
import { bindJournalEvents, loadJournal, renderJournal } from "./journal";
import { bindExportEvents, loadExport, renderExport } from "./export";
import { bindSettingsEvents, loadSettings, renderSettings } from "./settings";
import "./styles.css";

const views = {
  review: { load: loadReview, render: renderReview },
  journal: { load: loadJournal, render: renderJournal },
  export: { load: loadExport, render: renderExport },
  settings: { load: loadSettings, render: renderSettings },
} satisfies Record<View, { load: () => Promise<void>; render: () => void }>;

async function switchView(view: View) {
  state.view = view;
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  document.querySelectorAll<HTMLElement>(".view").forEach((v) => {
    v.classList.toggle("active", v.id === "view-" + view);
  });
  await views[view].load();
  views[state.view].render();
}

function bindSidebarEvents() {
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((b) => {
    b.addEventListener("click", () => void switchView(b.dataset.view as View));
  });
  bindUpdateEvents();
}

async function bindBackendEvents() {
  if (!inTauri) return;
  await listen("zr:refresh", async () => {
    await Promise.all([refreshOverview(), views[state.view].load()]);
    views[state.view].render();
  });
  await listen<boolean>("zr:evaluating", (e) => {
    if (state.overview) state.overview.evaluating = e.payload;
    renderSidebar();
  });
  await listen<UpdateProgress>("zr:update-progress", (e) => setUpdateProgress(e.payload));
}

async function boot() {
  bindSidebarEvents();
  bindReviewEvents();
  bindJournalEvents();
  bindExportEvents();
  bindKeyboardEvents();
  bindSettingsEvents();
  await bindBackendEvents();

  const hash = location.hash.slice(1);
  if (hash === "journal" || hash === "export" || hash === "settings") {
    // Journal and export ranges depend on the local date from the overview.
    await refreshOverview();
    await switchView(hash);
  } else {
    await refreshAll();
    views[state.view].render();
  }
  window.setInterval(refreshOverview, 60_000);
}

void boot();
