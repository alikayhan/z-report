import { levelLabel, type PrLink } from "./api";
import { state } from "./state";

export const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
export const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const HTML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

export function esc(s: string): string {
  return s.replace(/[&<>]/g, (char) => HTML_ENTITIES[char]);
}

export function escAttr(s: string): string {
  return esc(s).replace(/"/g, "&quot;");
}

export const plural = (n: number, word: string, words = word + "s") => `${n} ${n === 1 ? word : words}`;

export function armConfirm(btn: HTMLElement, armed: string, label: string): boolean {
  if (btn.dataset.confirm === "1") {
    btn.dataset.confirm = "";
    btn.textContent = label;
    return true;
  }
  btn.dataset.confirm = "1";
  btn.textContent = armed;
  window.setTimeout(() => {
    btn.dataset.confirm = "";
    btn.textContent = label;
  }, 2500);
  return false;
}

let toastTimer: number | undefined;
export function toast(msg: string) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 3000);
}

export function repoName(repo: string | null): string {
  if (!repo) return "no repo";
  return repo.split("/").filter(Boolean).pop() ?? repo;
}

const dayFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
const shortDayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function shortDay(day: string): string {
  const d = parseCalendarDay(day);
  if (Number.isNaN(d.getTime())) return day;
  return shortDayFmt.format(d);
}

export function dayHeading(day: string): string {
  const d = parseCalendarDay(day);
  if (Number.isNaN(d.getTime())) return day;
  return dayFmt.format(d).replace(",", "").toUpperCase();
}

export function daySpan(day: string, dayEnd: string | null): string {
  return dayEnd && dayEnd !== day ? `${dayHeading(day)} – ${dayHeading(dayEnd)}` : dayHeading(day);
}

export function todayStr(): string {
  return state.overview?.today ?? new Date().toISOString().slice(0, 10);
}

function parseCalendarDay(day: string): Date {
  return new Date(`${day}T12:00:00`);
}

export function shiftDay(day: string, delta: number): string {
  const d = parseCalendarDay(day);
  d.setDate(d.getDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function weekStart(day: string): string {
  const d = parseCalendarDay(day);
  const dow = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dow);
  return d.toISOString().slice(0, 10);
}

export function relTime(iso: string | null): string {
  if (!iso) return "never";
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

export function meter(l: number): string {
  const n = Math.min(Math.max(l, 1), 5);
  return `<span class="meter" aria-hidden="true">${"●".repeat(n)}<span class="meter-rest">${"●".repeat(5 - n)}</span></span>`;
}

export function levelChip(l: number): string {
  return `<span class="level-chip l${l}">${meter(l)} ${esc(levelLabel(l))}</span>`;
}

export function metaLine(...parts: string[]): string {
  return parts.filter(Boolean).join(" · ");
}

export function sessionCodes(ids: string[]): string {
  const shown = ids.slice(0, 3).map((s) => s.replace(/-/g, "").slice(0, 8).toUpperCase());
  const extra = ids.length > 3 ? ` +${ids.length - 3}` : "";
  return shown.join(" · ") + extra;
}

export function outcomeRow(o: { claim: string; evidence_level: number; verified: boolean }, lead?: string): string {
  const mark =
    lead ??
    (o.verified
      ? `<span class="o-mark ok" title="Verified against local facts">✓</span>`
      : `<span class="o-mark warn" title="Could not be fully verified locally">△</span>`);
  return `<div class="outcome">${mark}<span class="o-claim">${esc(o.claim)}</span><i class="o-leader"></i>${levelChip(o.evidence_level)}</div>`;
}

export function prLinksRow(links: PrLink[]): string {
  const html = links
    .filter((pr) => pr.url.startsWith("https://"))
    .map(
      (pr) =>
        `<a class="pr-link" href="${escAttr(pr.url)}" target="_blank" rel="noopener noreferrer">PR ${esc(pr.repository)}#${esc(String(pr.number))}</a>`,
    )
    .join("");
  return html ? `<div class="pr-links">${html}</div>` : "";
}

export function handleAction(handler: (name: string, button: HTMLElement) => Promise<void>) {
  return (event: Event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (button) void handler(button.dataset.act!, button).catch(error => toast(String(error)));
  };
}
