import { save } from "@tauri-apps/plugin-dialog";
import { api, inTauri } from "./api";
import { state } from "./state";
import { $, esc, plural, shiftDay, shortDay, toast, todayStr, weekStart } from "./ui";

const PRESETS: [typeof state.exportPreset, string][] = [
  ["today", "Today"],
  ["week", "This week"],
  ["7days", "Last 7 days"],
  ["custom", "Custom"],
];

function rangeLabel(from: string, to: string): string {
  return from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`;
}

export function renderExport() {
  const [from, to] = presetRange(state.exportPreset);
  $("#chips").innerHTML = PRESETS.map(
    ([id, label]) =>
      `<button class="chip ${state.exportPreset === id ? "active" : ""}" data-preset="${id}"><span>${label}</span><span>${
        id === "custom" ? "" : esc(rangeLabel(...presetRange(id)))
      }</span></button>`
  ).join("");
  const custom = $("#custom-range");
  custom.hidden = state.exportPreset !== "custom";
  const fromEl = $("#export-from") as HTMLInputElement;
  const toEl = $("#export-to") as HTMLInputElement;
  fromEl.value = from;
  toEl.value = to;
  fromEl.max = todayStr();
  toEl.max = todayStr();

  $("#export-count").textContent = plural(state.exportEntries.length, "entry", "entries");
  $("#included").innerHTML = state.exportEntries.length
    ? `Included:<br>${state.exportEntries.map((e) => `— ${esc(e.title)}`).join("<br>")}`
    : "No approved achievements in this range yet.";
  $("#export-preview").textContent = state.exportPreview || "…";
}

function presetRange(preset: typeof state.exportPreset): [string, string] {
  const today = todayStr();
  switch (preset) {
    case "today":
      return [today, today];
    case "week":
      return [weekStart(today), today];
    case "7days":
      return [shiftDay(today, -6), today];
    case "custom":
      return [state.exportFrom || today, state.exportTo || today];
  }
}

export async function loadExport() {
  const [from, to] = presetRange(state.exportPreset);
  try {
    const data = await api.exportData(from, to);
    state.exportPreview = data.markdown;
    state.exportEntries = data.entries;
  } catch (e) {
    state.exportPreview = String(e);
    state.exportEntries = [];
  }
}

export function bindExportEvents() {
  $("#chips").addEventListener("click", async (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-preset]");
    if (!chip) return;
    state.exportPreset = chip.dataset.preset as typeof state.exportPreset;
    await loadExport();
    renderExport();
  });
  for (const id of ["#export-from", "#export-to"]) {
    $(id).addEventListener("change", async () => {
      state.exportFrom = ($("#export-from") as HTMLInputElement).value;
      state.exportTo = ($("#export-to") as HTMLInputElement).value;
      await loadExport();
      renderExport();
    });
  }
  $("#btn-copy").addEventListener("click", async () => {
    await navigator.clipboard.writeText(state.exportPreview);
    toast("Copied");
  });
  $("#btn-save").addEventListener("click", async () => {
    if (!inTauri) {
      toast("Saving to a file is available in the app");
      return;
    }
    const [from, to] = presetRange(state.exportPreset);
    const path = await save({
      defaultPath: from === to ? `z-report-${from}.md` : `z-report-${from}-to-${to}.md`,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (path) {
      await api.writeFile(path, state.exportPreview);
      toast(`Saved ${path.split("/").pop()}`);
    }
  });
}
