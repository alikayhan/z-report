import type { Candidate, EvalRun, JournalEntry, Overview, Settings } from "./types";

export type View = "review" | "journal" | "export" | "settings";

export const state = {
  view: "review" as View,
  overview: null as Overview | null,
  pending: [] as Candidate[],
  discarded: [] as Candidate[],
  journal: [] as JournalEntry[],
  journalQuery: "",
  selId: null as string | null,
  draft: null as Candidate | null,
  selection: new Set<string>(),
  drawerOpen: false,
  impactForId: null as string | null,
  exportPreset: "today" as "today" | "week" | "7days" | "custom",
  exportFrom: "",
  exportTo: "",
  exportPreview: "",
  exportEntries: [] as JournalEntry[],
  settings: null as Settings | null,
  evalRuns: [] as EvalRun[],
  lastError: "",
  updateBusy: false,
  updateProgress: null as { downloaded: number; total: number | null } | null,
};
