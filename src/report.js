import fs from 'node:fs';
import { db } from './db.js';
import { SLIDERS, BLOCKERS, PROCESSES, MOTIVATIONS } from './questions.js';
import { cycleAggregates, shuffle } from './aggregates.js';

// The monthly management report, as a PDF: ONE month per report. Scores with
// the change against the previous month, what blocks the team, what motivates
// them, every comment, and the private-concerns appendix for that month.
// Rendered from HTML by headless Chromium (playwright-core; CHROMIUM_PATH in
// the container, Chrome for Testing on a Mac). A month under the anonymity
// floor shows its response count only.
//
// ANONYMITY: all free text is shuffled per render; nothing per person exists
// in the source data to begin with (see src/db.js).
// STYLE: plain punctuation only. No em or en dashes anywhere in the output.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const monthName = (c) => { const [y, m] = c.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' }); };
const prevCycle = (c) => { const [y, m] = c.split('-').map(Number); const d = new Date(y, m - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const scoreColor = (v) => (v <= 3 ? '#d6453d' : v <= 6 ? '#e0862f' : v <= 8 ? '#6aa63c' : '#2b8a3e');
const scoreWord = (v) => (v <= 3 ? 'Weak' : v <= 6 ? 'Okay' : v <= 8 ? 'Good' : 'Strong');
const pct = (n, d) => (d ? Math.round((100 * n) / d) : 0);
const labelOf = (list, key) => (list.find((i) => i.key === key) || {}).label || key;
const MOT_COLORS = { salary: '#e0862f', benefits: '#2563eb', work: '#2b8a3e', no_idea: '#d6453d' };
// Entries like ".", "no", "nothing" carry no content and only clutter the page.
const meaningful = (t) => /[a-z0-9]{3,}/i.test(String(t || '')) && !/^(n\/?a|none|no|nothing|nil|-+|\.+)\.?$/i.test(String(t).trim());

export function latestCycle() {
  return db.prepare('SELECT cycle FROM responses ORDER BY cycle DESC LIMIT 1').get()?.cycle || null;
}

function monthData(cycle) {
  if (!cycle) return null;
  const a = cycleAggregates(cycle);
  if (!a.count) return null;
  return {
    cycle, teamSize: db.prepare('SELECT COUNT(*) AS n FROM recipients').get().n,
    count: a.count, averages: a.averages, blockers: a.blockers, processes: a.processes, motivations: a.motivations,
    motivationNotes: shuffle(a.motivationNotes), blockerOthers: shuffle(a.blockerOthers.filter(meaningful)), processOthers: shuffle(a.processOthers.filter(meaningful)),
    comments: shuffle(a.comments.filter(meaningful)), concerns: shuffle(a.concerns.filter((c) => meaningful(c.text))),
    upward: { start: shuffle(a.upward.start.filter(meaningful)), stop: shuffle(a.upward.stop.filter(meaningful)), continue: shuffle(a.upward.continue.filter(meaningful)) },
  };
}

// Numbers the email body shows, computed the same way as the PDF.
export function monthHeadline(cycle, minResponses = 5) {
  const m = monthData(cycle);
  if (!m) return null;
  const visible = m.count >= minResponses;
  const mood = visible ? SLIDERS.reduce((s, k) => s + m.averages[k.key], 0) / SLIDERS.length : null;
  const rows = visible ? SLIDERS.map((s) => ({ label: s.label, v: m.averages[s.key] })) : [];
  const strongest = rows.length ? rows.slice().sort((a, b) => b.v - a.v)[0] : null;
  const weakest = rows.length ? rows.slice().sort((a, b) => a.v - b.v)[0] : null;
  return { cycle, month: monthName(cycle), responses: m.count, teamSize: m.teamSize, participation: pct(m.count, m.teamSize), visible, mood, strongest, weakest, comments: m.comments.length, concerns: m.concerns.length };
}

// ---------- charts ----------
function hbars(items, { colorFn = null, total = null } = {}) {
  const top = Math.max(1, ...items.map((i) => i.value));
  return `<div class="bars">${items.map((i) => {
    const w = Math.max(0, (100 * i.value) / top);
    const c = colorFn ? colorFn(i, top) : '#2563eb';
    const right = total != null ? `${i.value} <span class="muted">(${pct(i.value, total)}%)</span>` : esc(i.display ?? i.value);
    return `<div class="bar-row"><div class="bar-label">${esc(i.label)}</div><div class="bar-track"><div class="bar-fill" style="width:${w}%;background:${c}"></div></div><div class="bar-val" style="color:${c}">${right}</div></div>`;
  }).join('')}</div>`;
}

function donut(parts, total) {
  const R = 54, r = 34, cx = 70, cy = 70; let a0 = -Math.PI / 2; const segs = [];
  for (const p of parts) {
    if (!p.value) continue;
    const a1 = a0 + (2 * Math.PI * p.value) / total;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const x0 = cx + R * Math.cos(a0), y0 = cy + R * Math.sin(a0), x1 = cx + R * Math.cos(a1), y1 = cy + R * Math.sin(a1);
    const xi0 = cx + r * Math.cos(a1), yi0 = cy + r * Math.sin(a1), xi1 = cx + r * Math.cos(a0), yi1 = cy + r * Math.sin(a0);
    segs.push(`<path d="M${x0.toFixed(1)},${y0.toFixed(1)} A${R},${R} 0 ${large} 1 ${x1.toFixed(1)},${y1.toFixed(1)} L${xi0.toFixed(1)},${yi0.toFixed(1)} A${r},${r} 0 ${large} 0 ${xi1.toFixed(1)},${yi1.toFixed(1)} Z" fill="${p.color}"/>`);
    a0 = a1;
  }
  const legend = parts.map((p) => `<div class="lg"><i style="background:${p.color}"></i>${esc(p.label)} <b>${pct(p.value, total)}%</b> <span class="muted">(${p.value})</span></div>`).join('');
  return `<div class="donut"><svg viewBox="0 0 140 140">${segs.join('')}<text x="70" y="66" text-anchor="middle" class="dn">${total}</text><text x="70" y="82" text-anchor="middle" class="dl">answers</text></svg><div class="legend">${legend}</div></div>`;
}

const kpi = (label, value, note, color = '#2563eb') => `<div class="kpi" style="border-top-color:${color}"><div class="k-label">${esc(label)}</div><div class="k-value" style="color:${color}">${esc(value)}</div><div class="k-note">${esc(note)}</div></div>`;
const quotes = (list, cls = '') => (list.length ? `<div class="quotes">${list.map((q) => `<div class="q ${cls}">${esc(q)}</div>`).join('')}</div>` : '<p class="muted">Nothing written this month.</p>');

export function buildReportHtml({ cycle = latestCycle(), minResponses = 5, generatedAt = new Date() } = {}) {
  const m = monthData(cycle);
  const month = cycle ? monthName(cycle) : 'Team Pulse';
  const style = `<style>
  @page { size: A4; margin: 13mm 13mm 15mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #111827; font: 11.5pt/1.5 -apple-system, "Helvetica Neue", "Liberation Sans", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .muted { color: #6b7280; }
  .band { display: flex; justify-content: space-between; align-items: flex-end; background: #10141f; color: #fff; border-bottom: 3px solid #dc2626; border-radius: 10px; padding: 16px 20px; }
  .band .eyebrow { color: #9ca3af; } .band h1 { margin: 2px 0 0; font-size: 22pt; letter-spacing: -0.01em; } .band .right { color: #9ca3af; font-size: 10pt; text-align: right; }
  .eyebrow { font-size: 9.5pt; letter-spacing: .12em; text-transform: uppercase; color: #6b7280; }
  h3 { font-size: 11pt; text-transform: uppercase; letter-spacing: .06em; color: #374151; margin: 16px 0 8px; page-break-after: avoid; }
  h3 .sub { text-transform: none; letter-spacing: 0; color: #9ca3af; font-weight: 500; font-size: 9.5pt; margin-left: 6px; }
  .kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-top: 12px; }
  .kpi { border: 1px solid #e5e7eb; border-top: 3px solid #2563eb; border-radius: 10px; padding: 10px 12px; }
  .k-label { font-size: 8.5pt; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; }
  .k-value { font-size: 19pt; font-weight: 700; line-height: 1.15; margin-top: 2px; } .k-note { font-size: 8.5pt; color: #6b7280; }
  .callouts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 10px; }
  .co { border-radius: 10px; padding: 10px 12px; border: 1px solid #e5e7eb; } .co.good { background: #f0fdf4; } .co.bad { background: #fef2f2; } .co.amber { background: #fffbeb; }
  .co-l { font-size: 8.5pt; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; } .co-v { font-weight: 700; font-size: 11pt; } .co-n { font-size: 9.5pt; color: #4b5563; }
  .bars { display: flex; flex-direction: column; gap: 5px; }
  .bar-row { display: grid; grid-template-columns: 38% 1fr 130px; gap: 10px; align-items: center; }
  .bar-label { font-size: 10pt; color: #374151; } .bar-track { background: #e4eafb; border-radius: 4px; height: 11px; overflow: hidden; } .bar-fill { height: 100%; border-radius: 4px; }
  .bar-val { font-size: 9.5pt; font-weight: 700; text-align: right; white-space: nowrap; }
  .delta { font-weight: 600; font-size: 8.5pt; margin-left: 4px; } .delta.up { color: #16a34a; } .delta.down { color: #dc2626; } .delta.flat { color: #9ca3af; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; } .two .bar-row { grid-template-columns: 46% 1fr 70px; }
  .donut { display: flex; gap: 22px; align-items: center; page-break-inside: avoid; } .donut svg { width: 140px; height: 140px; flex: none; }
  .dn { font-size: 20px; font-weight: 700; fill: #111827; } .dl { font-size: 9px; fill: #6b7280; }
  .legend { display: flex; flex-direction: column; gap: 5px; font-size: 10pt; }
  .lg i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 7px; vertical-align: -1px; }
  .quotes { display: flex; flex-direction: column; gap: 5px; }
  .q { border-left: 3px solid #d1d5db; background: #f9fafb; border-radius: 0 6px 6px 0; padding: 6px 10px; font-size: 9.75pt; line-height: 1.45; color: #374151; page-break-inside: avoid; white-space: pre-wrap; }
  .q.urgent { border-left-color: #dc2626; background: #fef2f2; }
  .tag { display: inline-block; font-size: 8pt; font-weight: 700; color: #dc2626; border: 1px solid #fecaca; border-radius: 4px; padding: 0 5px; margin-right: 4px; }
  .group { margin: 8px 0 12px; } .g-head { font-size: 9.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: #4b5563; margin-bottom: 5px; page-break-after: avoid; }
  .card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 14px 16px; margin-top: 12px; }
  .appendix { margin-top: 16px; } .appendix .band { background: #3b0a0a; } .appendix .lead { page-break-inside: avoid; }
  .legendbox { margin-top: 10px; font-size: 9pt; color: #6b7280; display: flex; gap: 14px; flex-wrap: wrap; }
  .sw { display: inline-block; width: 10px; height: 10px; border-radius: 3px; vertical-align: -1px; margin-right: 4px; }
</style>`;
  const head = (title, sub, right) => `<div class="band"><div><div class="eyebrow">K-Brands · Team Pulse</div><h1>${esc(title)}</h1><div class="eyebrow" style="margin-top:4px">${esc(sub)}</div></div><div class="right">${right}</div></div>`;
  const generated = generatedAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  if (!m) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Team Pulse: ${esc(month)}</title>${style}</head><body>${head(month, 'How the team feels this month', `generated ${generated}`)}<div class="card">No responses were recorded for this month.</div></body></html>`;
  }
  const part = pct(m.count, m.teamSize);
  const partColor = part >= 70 ? '#2b8a3e' : part >= 40 ? '#e0862f' : '#d6453d';
  if (m.count < minResponses) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Team Pulse: ${esc(month)}</title>${style}</head><body>
      ${head(month, 'How the team feels this month', `Team of ${m.teamSize} · ${m.count} responded<br>generated ${generated}`)}
      <div class="kpis">${kpi('Responses', String(m.count), `of ${m.teamSize} people`, partColor)}${kpi('Participation', part + '%', 'below the reporting floor', '#d6453d')}</div>
      <div class="card"><b>Not enough responses to report.</b> Results are shown only once at least ${minResponses} people have answered, so that averages and comments can never point at an individual. ${m.count} ${m.count === 1 ? 'person' : 'people'} answered this month.</div>
    </body></html>`;
  }

  const prev = monthData(prevCycle(cycle));
  const prevOk = prev && prev.count >= minResponses ? prev : null;
  const avgAll = SLIDERS.reduce((s, k) => s + m.averages[k.key], 0) / SLIDERS.length;
  const scoreRows = SLIDERS.map((s) => {
    const v = m.averages[s.key]; const pv = prevOk ? prevOk.averages[s.key] : null;
    const d = pv != null ? v - pv : null;
    const delta = d == null ? '' : Math.abs(d) < 0.05 ? '<span class="delta flat">no change</span>' : d > 0 ? `<span class="delta up">▲ ${d.toFixed(1)}</span>` : `<span class="delta down">▼ ${Math.abs(d).toFixed(1)}</span>`;
    return { label: s.label, value: v, display: `${v.toFixed(1)}/10 · ${Math.round(v * 10)}% ${delta}` };
  });
  const scoreBars = `<div class="bars">${scoreRows.map((r) => `<div class="bar-row"><div class="bar-label">${esc(r.label)}</div><div class="bar-track"><div class="bar-fill" style="width:${r.value * 10}%;background:${scoreColor(r.value)}"></div></div><div class="bar-val" style="color:${scoreColor(r.value)}">${r.display}</div></div>`).join('')}</div>`;
  const severity = (i, top) => (i.value === 0 ? '#c3cad6' : i.value === top ? '#d6453d' : i.value >= top / 2 ? '#e0862f' : '#2563eb');
  const dist = (counts, list) => hbars(list.map((i) => ({ label: i.label, value: counts[i.key] || 0 })).sort((a, b) => b.value - a.value), { total: m.count, colorFn: severity });
  const motParts = MOTIVATIONS.map((x) => ({ label: x.label, value: m.motivations[x.key] || 0, color: MOT_COLORS[x.key] || '#2563eb' }));
  const motTotal = motParts.reduce((s, p) => s + p.value, 0);
  const notesByMot = MOTIVATIONS.map((x) => ({ label: x.label, color: MOT_COLORS[x.key], items: m.motivationNotes.filter((n) => n.m === x.key).map((n) => n.text).filter(meaningful) })).filter((g) => g.items.length);
  const up = m.upward;
  const topBlocker = Object.entries(m.blockers).sort((a, b) => b[1] - a[1])[0];
  const strongest = scoreRows.slice().sort((a, b) => b.value - a.value)[0];
  const weakest = scoreRows.slice().sort((a, b) => a.value - b.value)[0];
  const urgent = m.concerns.filter((c) => c.urgent).length;
  const prevMood = prevOk ? SLIDERS.reduce((s, k) => s + prevOk.averages[k.key], 0) / SLIDERS.length : null;
  const moodNote = prevMood == null ? `${scoreWord(avgAll)} · average of all six scores` : `${scoreWord(avgAll)} · was ${prevMood.toFixed(1)} in ${monthName(prevCycle(cycle)).split(' ')[0]}`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Team Pulse: ${esc(month)}</title>${style}</head><body>
  ${head(month, 'How the team feels this month', `Team of ${m.teamSize} · ${m.count} responded<br>generated ${generated}`)}
  <div class="kpis">
    ${kpi('Responses', String(m.count), `of ${m.teamSize} people`, partColor)}
    ${kpi('Participation', part + '%', part >= 70 ? 'healthy' : part >= 40 ? 'okay, room to grow' : 'low, needs a push', partColor)}
    ${kpi('Overall mood', avgAll.toFixed(1) + '/10', moodNote, scoreColor(avgAll))}
    ${kpi('Comments', String(m.comments.length), 'written in full', '#1f2937')}
    ${kpi('Private concerns', String(m.concerns.length), urgent + ' flagged urgent', urgent ? '#d6453d' : '#1f2937')}
  </div>
  <div class="callouts">
    <div class="co good"><div class="co-l">Strongest</div><div class="co-v">${esc(strongest.label)}</div><div class="co-n">${strongest.value.toFixed(1)}/10</div></div>
    <div class="co bad"><div class="co-l">Weakest</div><div class="co-v">${esc(weakest.label)}</div><div class="co-n">${weakest.value.toFixed(1)}/10</div></div>
    <div class="co amber"><div class="co-l">Top blocker</div><div class="co-v">${esc(labelOf(BLOCKERS, topBlocker[0]))}</div><div class="co-n">${topBlocker[1]} of ${m.count} (${pct(topBlocker[1], m.count)}%)</div></div>
  </div>
  <h3>How the team is doing <span class="sub">score out of 10 · % of maximum${prevOk ? ` · change vs ${monthName(prevCycle(cycle))}` : ''}</span></h3>
  ${scoreBars}
  <div class="legendbox"><span><i class="sw" style="background:#2b8a3e"></i>Strong 8 to 10</span><span><i class="sw" style="background:#6aa63c"></i>Good 6 to 8</span><span><i class="sw" style="background:#e0862f"></i>Okay 3 to 6</span><span><i class="sw" style="background:#d6453d"></i>Weak 0 to 3</span></div>
  <div class="two">
    <div><h3>Biggest blocker <span class="sub">people · % of responses</span></h3>${dist(m.blockers, BLOCKERS)}</div>
    <div><h3>Process to improve <span class="sub">people · % of responses</span></h3>${dist(m.processes, PROCESSES)}</div>
  </div>
  <h3>What motivates the team</h3>
  ${donut(motParts, motTotal)}
  <h3>In their words <span class="sub">anonymous · random order · ${m.comments.length} comments</span></h3>
  ${quotes(m.comments)}
  ${notesByMot.length ? `<h3>Why they show up <span class="sub">their own explanation of what motivates them</span></h3>${notesByMot.map((g) => `<div class="group"><div class="g-head" style="color:${g.color}">${esc(g.label)} · ${g.items.length}</div>${quotes(g.items)}</div>`).join('')}` : ''}
  ${m.blockerOthers.length || m.processOthers.length ? `<h3>"Other" write-ins</h3>${m.blockerOthers.length ? `<div class="group"><div class="g-head">Blocker: other</div>${quotes(m.blockerOthers)}</div>` : ''}${m.processOthers.length ? `<div class="group"><div class="g-head">Process: other</div>${quotes(m.processOthers)}</div>` : ''}` : ''}
  ${(up.start.length + up.stop.length + up.continue.length) ? `<h3>Upward feedback for management <span class="sub">opt-in</span></h3>
    ${up.start.length ? `<div class="group"><div class="g-head" style="color:#2b8a3e">Start</div>${quotes(up.start)}</div>` : ''}
    ${up.stop.length ? `<div class="group"><div class="g-head" style="color:#d6453d">Stop</div>${quotes(up.stop)}</div>` : ''}
    ${up.continue.length ? `<div class="group"><div class="g-head" style="color:#2563eb">Continue</div>${quotes(up.continue)}</div>` : ''}` : ''}
  <section class="appendix">
    <div class="lead">
      ${head('Private concerns', 'Management only', `${esc(month)}<br>${m.concerns.length} concerns · ${urgent} urgent`)}
      <p class="muted" style="margin:10px 0 6px">Written in the private box that goes only to management. Anonymous and in random order. Never shown to the team.</p>
    </div>
    ${m.concerns.length ? `<div class="quotes">${m.concerns.map((c) => `<div class="q ${c.urgent ? 'urgent' : ''}">${c.urgent ? '<span class="tag">URGENT</span> ' : ''}${esc(c.text)}</div>`).join('')}</div>` : '<p class="muted">None this month.</p>'}
  </section>
</body></html>`;
}

function chromiumPath() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (!found) throw new Error('No Chromium found for PDF rendering (set CHROMIUM_PATH).');
  return found;
}

export async function renderReportPdf(opts = {}) {
  const html = buildReportHtml(opts);
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({
    executablePath: chromiumPath(),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.emulateMedia({ media: 'print' });
    return await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true, margin: { top: '13mm', right: '13mm', bottom: '15mm', left: '13mm' } });
  } finally {
    await browser.close();
  }
}
