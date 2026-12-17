import { agentsLabel, api, type EvalRun, type Settings } from "./api";
import { state } from "./state";
import { refreshOverview } from "./sidebar";
import { $, armConfirm, esc, escAttr, handleAction, toast } from "./ui";

export function renderSettings() {
  const s = state.settings;
  if (!s) return;
  const o = state.overview;
  const metered = o?.metered ?? false;
  const evaluators = o?.evaluators ?? [];
  const primary = evaluators.find((e) => e.found);
  $("#settings-col").innerHTML = `
    <div class="settings-section">
      <h3>Schedule</h3>
      <div class="setting-row">
        <label for="set-zread">Daily Z-read at</label>
        <input type="time" id="set-zread" value="${escAttr(s.zread_time)}">
      </div>
      <div class="setting-row">
        <label for="set-scan">Collect evidence every</label>
        <input type="number" id="set-scan" min="5" max="240" value="${s.scan_interval_min}">
      </div>
      <p class="setting-hint">Minutes between local transcript scans. Scanning is local only — nothing is sent anywhere.</p>
    </div>

    <div class="settings-section">
      <h3>Privacy</h3>
      <div class="setting-row">
        <label for="set-prompts">Keep prompt excerpts in evidence</label>
        <input type="checkbox" id="set-prompts" ${s.retain_prompts ? "checked" : ""}>
      </div>
      <p class="setting-hint">Off = only metadata (files, commands, commits) is stored and shown to the evaluator. Full transcripts are never copied; Z Report only references the session files Claude Code and Codex already keep.</p>
      <div class="setting-row">
        <label for="set-retention">Keep unreviewed candidates for</label>
        <input type="number" id="set-retention" min="0" max="3650" value="${s.retention_days}">
      </div>
      <p class="setting-hint">Days. 0 keeps them forever. Approved journal entries are always kept. Stored session evidence is kept for 97 days; reads cover the latest 15 days. Original transcripts are never deleted.</p>
      <label class="setting-hint" for="set-repos" style="display:block">Excluded repositories (one path per line)</label>
      <textarea class="repos" id="set-repos">${esc(s.excluded_repos.join("\n"))}</textarea>
    </div>

    <div class="settings-section">
      <h3>Evaluator</h3>
      ${evaluators
        .map(
          (e, i) => `<div class="setting-row">
        <label>${i === 0 ? "Runs on" : "Falls back to"}</label>
        <span style="font-family:var(--mono);font-size:11px">${esc(agentsLabel([e.agent]))} · ${esc(e.model)} · ${esc(e.effort)}${e.found ? "" : " · not installed"}</span>
      </div>`,
        )
        .join("")}
      <p class="setting-hint">Claude Code evaluates whenever it is installed and the run succeeds. If it is missing or a run fails, the same evidence goes to Codex instead, and the run records which model answered.</p>
      <div class="setting-row">
        <label for="set-auto-catchup">Catch up in Claude Code after 24 hours</label>
        <input type="checkbox" id="set-auto-catchup" ${s.auto_catchup ? "checked" : ""}>
      </div>
      <div class="setting-row">
        <label for="set-cost-limit">${metered ? "Stop a Claude Code run past a $5 cost limit" : "Stop a Claude Code run past a high usage limit"}</label>
        <input type="checkbox" id="set-cost-limit" ${s.cost_limit_enabled ? "checked" : ""}>
      </div>
      <p class="setting-hint">A safety valve on any single Claude Code evaluation; Codex has no equivalent cap. Turn off to let a run finish no matter how large (uncapped).</p>
      <div class="boundary-note">
        <strong>What leaves this Mac:</strong> evaluation runs on your own Claude Code
        account — or on your Codex account when Claude Code is missing or its run fails —
        and sends the prepared evidence package (session excerpts from both Claude Code
        and Codex, file paths, command results including those from delegated
        sub-sessions, the names of external tools you used to change something, commit
        and pull request metadata) to Anthropic, or to OpenAI for a Codex run — the same
        boundary as using that tool itself. Transcripts from either tool are only ever
        read locally. ${primary ? "" : "<strong>Neither the Claude Code nor the Codex CLI was found — install one to run evaluations.</strong>"}
        Z Report has no backend, no analytics, and no telemetry of its own.
      </div>
    </div>

    <div class="settings-section">
      <h3>Recent evaluations</h3>
      ${renderRuns(state.evalRuns, metered, primary ? agentsLabel([primary.agent]) : "")}
    </div>

    <div class="settings-section">
      <h3>Danger</h3>
      <div class="setting-row">
        <label>Erase evidence, candidates, journal, and settings</label>
        <button class="key-dark danger" data-act="delete-all">Delete all data</button>
      </div>
    </div>`;

  const bind = (id: string, change: (value: string) => Partial<Settings>) => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement;
    el.addEventListener("change", async () => {
      const patch = change(el instanceof HTMLInputElement && el.type === "checkbox" ? String(el.checked) : el.value);
      try {
        await api.setSettings(patch);
        Object.assign(s, patch);
        await refreshOverview();
      } catch (error) {
        toast(String(error));
        await loadSettings();
        renderSettings();
      }
    });
  };
  bind("set-zread", (v) => ({ zread_time: v || "18:00" }));
  bind("set-scan", (v) => ({ scan_interval_min: Math.max(5, Number(v) || 30) }));
  bind("set-prompts", (v) => ({ retain_prompts: v === "true" }));
  bind("set-retention", (v) => ({ retention_days: Math.max(0, Number(v) || 0) }));
  bind("set-repos", (v) => ({ excluded_repos: v.split("\n").map((l) => l.trim()).filter(Boolean) }));
  bind("set-auto-catchup", (v) => ({ auto_catchup: v === "true" }));
  bind("set-cost-limit", (v) => ({ cost_limit_enabled: v === "true" }));
}

async function loadRuns() {
  state.evalRuns = await api.evalRuns();
}

function renderRuns(runs: EvalRun[], metered: boolean, tool: string): string {
  if (runs.length === 0) {
    return `<p class="setting-hint">No evaluations yet.</p>`;
  }
  return `<table class="runs-table">
    <tr><th>Day</th><th>Kind</th><th>Model</th>${metered ? "<th>Cost</th>" : ""}<th>Found</th><th></th></tr>
    ${runs
      .slice(0, 8)
      .map(
        (r) => `<tr>
          <td>${esc(r.day.slice(5))}</td>
          <td>${esc(r.kind)}</td>
          <td>${esc(r.model ?? "—")}</td>
          ${metered ? `<td>${r.cost_usd != null ? "$" + r.cost_usd.toFixed(2) : "—"}</td>` : ""}
          <td>${r.candidate_count}</td>
          <td class="${r.status === "ok" ? "ok" : "err"}" title="${escAttr(r.error ?? "")}">${esc(r.status)}</td>
        </tr>`
      )
      .join("")}
  </table>${metered ? "" : `<p class="setting-hint">Runs are included in your ${tool ? esc(tool) + " " : ""}subscription — no per-run charge.</p>`}`;
}

export async function loadSettings() {
  const [settings] = await Promise.all([api.getSettings(), loadRuns()]);
  state.settings = settings;
}

export function bindSettingsEvents() {
  $("#settings-col").addEventListener("click", handleAction(async (act, button) => {
    if (act !== "delete-all" || !armConfirm(button, "Click again to erase everything", "Delete all data")) return;
    await api.deleteAllData();
    state.draft = null;
    await Promise.all([loadSettings(), refreshOverview()]);
    renderSettings();
  }));
}
