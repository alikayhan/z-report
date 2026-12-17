import { agentsLabel, api, levelLabel, type JournalEntry } from "./api";
import { state } from "./state";
import {
  $, armConfirm, daySpan, esc, escAttr, metaLine, meter, outcomeRow, plural, prLinksRow,
  repoName, toast, todayStr,
} from "./ui";

function entryMarkdown(e: JournalEntry): string {
  let md = `### ${e.title}\n_${levelLabel(e.evidence_level)}_\n\n${e.contribution}\n\n`;
  md += e.outcomes.map((o) => `- ${o.verified ? "✓" : "△"} ${o.claim} _(${levelLabel(o.evidence_level)})_`).join("\n");
  for (const pr of e.pr_links) {
    md += `\n- PR ${pr.repository}#${pr.number}: ${pr.url}`;
  }
  return md;
}

export function renderJournal() {
  const roll = $("#roll");
  const entries = state.journal;
  $("#journal-count").textContent = plural(entries.length, "entry", "entries");

  let inner = `<div class="roll-head">
    <div class="r-store">Z Report — approved journal</div>
    <div class="r-sub">Private · this Mac only</div>
  </div>`;

  if (!entries.length) {
    inner += `<hr class="dash"><p class="roll-empty">${
      state.journalQuery
        ? "Nothing matches that search."
        : "Approve your first achievement and it is recorded here — private, on this Mac."
    }</p>`;
  }

  let lastDay = "";
  for (const e of entries) {
    const dayLabel = daySpan(e.day, e.day_end);
    if (dayLabel !== lastDay) {
      inner += `<div class="perf"></div><div class="roll-day">· ${esc(dayLabel)} ·</div>`;
      lastDay = dayLabel;
    } else {
      inner += `<div class="perf"></div><div style="height:16px"></div>`;
    }
    const metaLeft = metaLine(
      repoName(e.repo),
      agentsLabel(e.agents),
      `approved ${e.approved_at.slice(0, 10)}`,
      e.edited ? "edited" : "",
    );
    const impactUi =
      state.impactForId === e.id
        ? `<div class="impact-form">
            <input class="edit-field" id="impact-note" placeholder="What real-world outcome did you observe?">
            <button class="key-ink violet" data-record="${escAttr(e.id)}">Record</button>
            <button class="key-ink" data-impact-cancel="1">Cancel</button>
          </div>`
        : "";
    inner += `<div class="entry" data-entry="${escAttr(e.id)}">
      <h2 class="r-title">${esc(e.title)}</h2>
      <p class="r-body">${esc(e.contribution)}</p>
      ${e.outcomes.map((o) => outcomeRow(o)).join("")}
      ${prLinksRow(e.pr_links)}
      <div class="entry-meta"><span>${esc(metaLeft)}</span><span>${meter(e.evidence_level)} ${esc(levelLabel(e.evidence_level))}</span></div>
      ${impactUi}
      <div class="entry-actions">
        ${e.evidence_level < 5 ? `<button class="key-ink" data-impact="${escAttr(e.id)}" title="Record a real-world outcome you observed">Confirm impact</button>` : ""}
        <button class="key-ink" data-copy-entry="${escAttr(e.id)}">Copy as Markdown</button>
        <button class="key-ink danger" data-delete-entry="${escAttr(e.id)}">Delete</button>
      </div>
    </div>`;
  }

  if (entries.length) inner += `<div class="roll-end">· · · end of tape · · ·</div>`;
  roll.innerHTML = `<div class="tear top"></div><div class="paper">${inner}</div><div class="tear"></div>`;
}

export async function loadJournal() {
  state.journal = await api.journal("1970-01-01", todayStr(), state.journalQuery || undefined);
}

export function bindJournalEvents() {
  let searchTimer: number | undefined;
  $("#journal-search").addEventListener("input", (e) => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(async () => {
      state.journalQuery = (e.target as HTMLInputElement).value;
      await loadJournal();
      renderJournal();
    }, 220);
  });

  $("#roll").addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    const impact = target.closest<HTMLElement>("[data-impact]");
    if (impact) {
      state.impactForId = impact.dataset.impact!;
      renderJournal();
      ($("#impact-note") as HTMLInputElement | null)?.focus();
      return;
    }
    if (target.closest("[data-impact-cancel]")) {
      state.impactForId = null;
      renderJournal();
      return;
    }
    const record = target.closest<HTMLElement>("[data-record]");
    if (record) {
      const note = ($("#impact-note") as HTMLInputElement).value.trim();
      await api.confirmImpact(record.dataset.record!, note);
      state.impactForId = null;
      await loadJournal();
      renderJournal();
      toast("Impact recorded — this entry is now marked “Impact confirmed”");
      return;
    }
    const copy = target.closest<HTMLElement>("[data-copy-entry]");
    if (copy) {
      const entry = state.journal.find((x) => x.id === copy.dataset.copyEntry);
      if (entry) {
        await navigator.clipboard.writeText(entryMarkdown(entry));
        toast("Copied");
      }
      return;
    }
    const del = target.closest<HTMLElement>("[data-delete-entry]");
    if (del) {
      if (!armConfirm(del, "Click again to delete", "Delete")) return;
      await api.deleteJournalEntry(del.dataset.deleteEntry!);
      await loadJournal();
      renderJournal();
    }
  });
  $("#roll").addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).id === "impact-note" && e.key === "Enter") {
      ($("#roll").querySelector("[data-record]") as HTMLElement | null)?.click();
    }
  });
}
