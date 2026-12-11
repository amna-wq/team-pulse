import crypto from 'node:crypto';
import { db } from './db.js';
import { sliderKeys, blockerKeys, processKeys, motivationKeys } from './questions.js';

// Fisher-Yates. Free-text lists are shuffled on every read so their display
// order never reflects submission order.
export function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Team-level aggregates for one month. Nothing here is per person: averages,
// counts, and free text with no author, token or timestamp attached.
export function cycleAggregates(cycle) {
  const rows = db.prepare('SELECT * FROM responses WHERE cycle = ?').all(cycle);
  const count = rows.length;
  const averages = {};
  for (const k of sliderKeys) {
    averages[k] = count ? rows.reduce((s, r) => s + r[k], 0) / count : null;
  }
  const blockers = Object.fromEntries(blockerKeys.map((k) => [k, 0]));
  const processes = Object.fromEntries(processKeys.map((k) => [k, 0]));
  const motivations = Object.fromEntries(motivationKeys.map((k) => [k, 0]));
  for (const r of rows) {
    if (r.blocker in blockers) blockers[r.blocker]++;
    if (r.process_improvement in processes) processes[r.process_improvement]++;
    if (r.motivation in motivations) motivations[r.motivation]++;
  }
  const blockerOthers = rows.map((r) => r.blocker_other).filter((t) => t && t.trim());
  const processOthers = rows.map((r) => r.process_other).filter((t) => t && t.trim());
  const motivationNotes = rows
    .filter((r) => r.motivation_why && r.motivation_why.trim())
    .map((r) => ({ m: r.motivation, text: r.motivation_why }));
  const comments = rows.map((r) => r.open_text).filter((t) => t && t.trim());
  const concerns = rows
    .filter((r) => r.concern && r.concern.trim())
    .map((r) => ({ text: r.concern, urgent: !!r.concern_urgent }));
  const upward = {
    start: rows.map((r) => r.upward_start).filter((t) => t && t.trim()),
    stop: rows.map((r) => r.upward_stop).filter((t) => t && t.trim()),
    continue: rows.map((r) => r.upward_continue).filter((t) => t && t.trim()),
  };
  return { count, averages, blockers, processes, motivations, motivationNotes, blockerOthers, processOthers, comments, concerns, upward };
}
