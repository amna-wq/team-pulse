import fs from 'node:fs';
import { db } from './db.js';
import { SLIDERS, BLOCKERS, PROCESSES, MOTIVATIONS } from './questions.js';
import { cycleAggregates, shuffle } from './aggregates.js';

// The monthly management report, as a PDF: every month to date, charts,
// percentages, what the team wrote. Rendered from HTML by headless Chromium
// (playwright-core; CHROMIUM_PATH in the container, Chrome for Testing on a
// Mac). Months under the anonymity floor show their count only.
//
// ANONYMITY: all free text is shuffled per render; nothing per person exists
// in the source data to begin with (see src/db.js).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const monthName = (c) => { const [y, m] = c.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' }); };
const shortMonth = (c) => { const [y, m] = c.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short' }); };
const scoreColor = (v) => (v <= 3 ? '#d6453d' : v <= 6 ? '#e0862f' : v <= 8 ? '#6aa63c' : '#2b8a3e');
const scoreWord = (v) => (v <= 3 ? 'Weak' : v <= 6 ? 'Okay' : v <= 8 ? 'Good' : 'Strong');
const pct = (n, d) => (d ? Math.round((100 * n) / d) : 0);
const labelOf = (list, key) => (list.find((i) => i.key === key) || {}).label || key;
const MOT_COLORS = { salary: '#e0862f', benefits: '#2563eb', work: '#2b8a3e', no_idea: '#d6453d' };
// Entries like ".", "no", "nothing" carry no content and only clutter the page.
const meaningful = (t) => /[a-z0-9]{3,}/i.test(String(t || '')) && !/^(n\/?a|none|no|nothing|nil|-+|\.+)\.?$/i.test(String(t).trim());

export function reportData() {
  const cycles = db.prepare('SELECT DISTINCT cycle FROM responses ORDER BY cycle').all().map((r) => r.cycle);
  const teamSize = db.prepare('SELECT COUNT(*) AS n FROM recipients').get().n;
  return cycles.map((cycle) => {
    const a = cycleAggregates(cycle);
    return {
      cycle, teamSize, count: a.count, averages: a.averages, blockers: a.blockers, processes: a.processes, motivations: a.motivations,
      motivationNotes: shuffle(a.motivationNotes), blockerOthers: shuffle(a.blockerOthers), processOthers: shuffle(a.processOthers),
      comments: shuffle(a.comments.filter(meaningful)), concerns: shuffle(a.concerns),
      upward: { start: shuffle(a.upward.start), stop: shuffle(a.upward.stop), continue: shuffle(a.upward.continue) },
    };
  });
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

function trendLines(months) {
  const shown = months.filter((m) => m.visible);
  if (shown.length < 2) return '<p class="muted">A trend appears once two months have enough responses.</p>';
  const W = 720, H = 260, P = 44;
  const x = (i) => P + (i * (W - 2 * P)) / (shown.length - 1);
  const y = (v) => H - P - ((v - 1) * (H - 2 * P)) / 9;
  const palette = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];
  const grid = [2, 4, 6, 8, 10].map((v) => `<line x1="${P}" y1="${y(v)}" x2="${W - P}" y2="${y(v)}" stroke="#e5e7eb"/><text x="${P - 8}" y="${y(v) + 4}" text-anchor="end" class="ax">${v}</text>`).join('');
  const series = SLIDERS.map((s, si) => {
    const pts = shown.map((m, i) => ({ x: x(i), y: y(m.averages[s.key]) }));
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    return `<path d="${d}" fill="none" stroke="${palette[si]}" stroke-width="2.5" stroke-linejoin="round"/>` + pts.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="${palette[si]}"/>`).join('');
  }).join('');
  const xl = shown.map((m, i) => `<text x="${x(i)}" y="${H - P + 20}" text-anchor="middle" class="ax">${shortMonth(m.cycle)} ${m.cycle.slice(0, 4)}</text>`).join('');
  const legend = SLIDERS.map((s, i) => `<div class="lg"><i style="background:${palette[i]}"></i>${esc(s.label)}</div>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="line">${grid}${series}${xl}</svg><div class="legend wrap">${legend}</div>`;
}

function participationChart(months) {
  const W = 720, H = 150, P = 36; const n = months.length; const bw = (W - 2 * P) / n - 30;
  const bars = months.map((m, i) => {
    const p = pct(m.count, m.teamSize); const h = (p / 100) * (H - 2 * P); const x0 = P + i * ((W - 2 * P) / n) + 15;
    const c = p >= 70 ? '#2b8a3e' : p >= 40 ? '#e0862f' : '#d6453d';
    return `<rect x="${x0}" y="${H - P - h}" width="${bw}" height="${h}" rx="6" fill="${c}"/><text x="${x0 + bw / 2}" y="${H - P - h - 6}" text-anchor="middle" class="bv" fill="${c}">${p}%</text><text x="${x0 + bw / 2}" y="${H - P + 18}" text-anchor="middle" class="ax">${shortMonth(m.cycle)} · ${m.count}/${m.teamSize}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="line">${bars}</svg>`;
}

// ---------- sections ----------
const kpi = (label, value, note, color = '#2563eb') => `<div class="kpi" style="border-top-color:${color}"><div class="k-label">${esc(label)}</div><div class="k-value" style="color:${color}">${esc(value)}</div><div class="k-note">${esc(note)}</div></div>`;
const quotes = (raw, cls = '') => { const list = (raw || []).filter(meaningful); return list.length ? `<div class="quotes">${list.map((q) => `<div class="q ${cls}">${esc(q)}</div>`).join('')}</div>` : '<p class="muted">Nothing written this month.</p>'; };

function monthSection(m, months, minResponses) {
  const part = pct(m.count, m.teamSize);
  const partColor = part >= 70 ? '#2b8a3e' : part >= 40 ? '#e0862f' : '#d6453d';
  if (!m.visible) {
    return `<section class="month">
      <div class="mhead"><div><div class="eyebrow">Monthly pulse</div><h2>${monthName(m.cycle)}</h2></div><div class="mhead-right">Team of ${m.teamSize} · ${m.count} responded</div></div>
      <div class="kpis">${kpi('Responses', String(m.count), `of ${m.teamSize} people`, partColor)}${kpi('Participation', part + '%', 'below the reporting floor', '#d6453d')}</div>
      <div class="card"><b>Not enough responses to report.</b> Results are shown only once at least ${minResponses} people have answered, so that averages and comments can never point at an individual. ${m.count} ${m.count === 1 ? 'person' : 'people'} answered this month.</div>
    </section>`;
  }
  const prevVisible = months.slice(0, months.indexOf(m)).filter((x) => x.visible).pop() || null;
  const avgAll = SLIDERS.reduce((s, k) => s + m.averages[k.key], 0) / SLIDERS.length;
  const scoreRows = SLIDERS.map((s) => {
    const v = m.averages[s.key]; const pv = prevVisible ? prevVisible.averages[s.key] : null;
    const d = pv != null ? v - pv : null;
    const delta = d == null ? '' : Math.abs(d) < 0.05 ? '<span class="delta flat">— same</span>' : d > 0 ? `<span class="delta up">▲ ${d.toFixed(1)}</span>` : `<span class="delta down">▼ ${Math.abs(d).toFixed(1)}</span>`;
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

  return `
  <section class="month">
    <div class="mhead"><div><div class="eyebrow">Monthly pulse</div><h2>${monthName(m.cycle)}</h2></div><div class="mhead-right">Team of ${m.teamSize} · ${m.count} responded</div></div>
    <div class="kpis">
      ${kpi('Responses', String(m.count), `of ${m.teamSize} people`, partColor)}
      ${kpi('Participation', part + '%', part >= 70 ? 'healthy' : part >= 40 ? 'okay — room to grow' : 'low — needs a push', partColor)}
      ${kpi('Overall mood', avgAll.toFixed(1) + '/10', scoreWord(avgAll) + ' · average of all six scores', scoreColor(avgAll))}
      ${kpi('Comments', String(m.comments.length), 'written in full', '#1f2937')}
      ${kpi('Private concerns', String(m.concerns.length), urgent + ' flagged urgent', urgent ? '#d6453d' : '#1f2937')}
    </div>
    <div class="callouts">
      <div class="co good"><div class="co-l">Strongest</div><div class="co-v">${esc(strongest.label)}</div><div class="co-n">${strongest.value.toFixed(1)}/10</div></div>
      <div class="co bad"><div class="co-l">Weakest</div><div class="co-v">${esc(weakest.label)}</div><div class="co-n">${weakest.value.toFixed(1)}/10</div></div>
      <div class="co amber"><div class="co-l">Top blocker</div><div class="co-v">${esc(labelOf(BLOCKERS, topBlocker[0]))}</div><div class="co-n">${topBlocker[1]} of ${m.count} (${pct(topBlocker[1], m.count)}%)</div></div>
    </div>
    <h3>How the team is doing <span class="sub">score out of 10 · % of maximum · change vs previous month</span></h3>
    ${scoreBars}
    <div class="two">
      <div><h3>Biggest blocker <span class="sub">people · % of responses</span></h3>${dist(m.blockers, BLOCKERS)}</div>
      <div><h3>Process to improve <span class="sub">people · % of responses</span></h3>${dist(m.processes, PROCESSES)}</div>
    </div>
    <h3>What motivates the team</h3>
    ${donut(motParts, motTotal)}
    <div class="pb"></div>
    <h3>In their words <span class="sub">anonymous · random order · ${m.comments.length} comments</span></h3>
    ${quotes(m.comments)}
    ${notesByMot.length ? `<h3>Why they show up <span class="sub">their own explanation of what motivates them</span></h3>${notesByMot.map((g) => `<div class="group"><div class="g-head" style="color:${g.color}">${esc(g.label)} · ${g.items.length}</div>${quotes(g.items)}</div>`).join('')}` : ''}
    ${m.blockerOthers.filter(meaningful).length || m.processOthers.filter(meaningful).length ? `<h3>"Other" write-ins</h3>${m.blockerOthers.filter(meaningful).length ? `<div class="group"><div class="g-head">Blocker — other</div>${quotes(m.blockerOthers)}</div>` : ''}${m.processOthers.filter(meaningful).length ? `<div class="group"><div class="g-head">Process — other</div>${quotes(m.processOthers)}</div>` : ''}` : ''}
    ${(up.start.length + up.stop.length + up.continue.length) ? `<h3>Upward feedback for management <span class="sub">opt-in</span></h3>
      ${up.start.length ? `<div class="group"><div class="g-head" style="color:#2b8a3e">Start</div>${quotes(up.start)}</div>` : ''}
      ${up.stop.length ? `<div class="group"><div class="g-head" style="color:#d6453d">Stop</div>${quotes(up.stop)}</div>` : ''}
      ${up.continue.length ? `<div class="group"><div class="g-head" style="color:#2563eb">Continue</div>${quotes(up.continue)}</div>` : ''}` : ''}
  </section>`;
}

function concernsAppendix(months) {
  const shown = months.filter((m) => m.visible);
  if (!shown.length) return '';
  return `<section class="month appendix">
    <div class="mhead"><div><div class="eyebrow">Appendix · management only</div><h2>Private concerns</h2></div><div class="mhead-right">Never shown to the team</div></div>
    <p class="muted">Written in the private box that goes only to management. Anonymous and in random order.</p>
    ${shown.map((m) => `<h3>${monthName(m.cycle)} <span class="sub">${m.concerns.length} concerns · ${m.concerns.filter((c) => c.urgent).length} urgent</span></h3>
      ${m.concerns.length ? `<div class="quotes">${m.concerns.map((c) => `<div class="q ${c.urgent ? 'urgent' : ''}">${c.urgent ? '<span class="tag">URGENT</span> ' : ''}${esc(c.text)}</div>`).join('')}</div>` : '<p class="muted">None.</p>'}`).join('')}
  </section>`;
}

export function buildReportHtml({ minResponses = 5, generatedAt = new Date() } = {}) {
  const months = reportData().map((m) => ({ ...m, visible: m.count >= minResponses }));
  if (!months.length) return '<!doctype html><html><body><p>No responses yet.</p></body></html>';
  const first = months[0], last = months[months.length - 1];
  const visible = months.filter((m) => m.visible);
  const overallRows = SLIDERS.map((s) => ({ label: s.label, cells: months.map((m) => (m.visible ? m.averages[s.key] : null)) }));
  const summaryTable = `<table class="tbl"><thead><tr><th>Question</th>${months.map((m) => `<th>${shortMonth(m.cycle)}</th>`).join('')}<th>Trend</th></tr></thead><tbody>${overallRows.map((r) => {
    const vis = r.cells.filter((v) => v != null); const d = vis.length >= 2 ? vis[vis.length - 1] - vis[0] : null;
    return `<tr><td>${esc(r.label)}</td>${r.cells.map((v) => (v == null ? '<td class="muted">—</td>' : `<td style="color:${scoreColor(v)};font-weight:700">${v.toFixed(1)}</td>`)).join('')}<td class="${d == null ? 'flat' : d > 0.05 ? 'up' : d < -0.05 ? 'down' : 'flat'}">${d == null ? '—' : d > 0.05 ? '▲ +' + d.toFixed(1) : d < -0.05 ? '▼ ' + d.toFixed(1) : '— flat'}</td></tr>`; }).join('')}
  <tr class="tot"><td>Responses</td>${months.map((m) => `<td>${m.count}</td>`).join('')}<td></td></tr><tr class="tot"><td>Participation</td>${months.map((m) => `<td>${pct(m.count, m.teamSize)}%</td>`).join('')}<td></td></tr></tbody></table>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Team Pulse — ${monthName(first.cycle)} to ${monthName(last.cycle)}</title>
<style>
  @page { size: A4; margin: 14mm 13mm 16mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #111827; font: 11.5pt/1.5 -apple-system, "Helvetica Neue", "Liberation Sans", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .muted { color: #6b7280; }
  .cover { height: 266mm; display: flex; flex-direction: column; justify-content: center; page-break-after: always; }
  .cover .band { background: #10141f; border-bottom: 4px solid #dc2626; border-radius: 10px; padding: 26px 30px; color: #fff; }
  .cover h1 { margin: 0; font-size: 30pt; letter-spacing: -0.01em; }
  .cover .band p { color: #9ca3af; margin: 8px 0 0; font-size: 12pt; }
  .cover .facts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-top: 26px; }
  .fact { border: 1px solid #e5e7eb; border-top: 3px solid #2563eb; border-radius: 10px; padding: 12px 14px; }
  .fact .n { font-size: 22pt; font-weight: 700; } .fact .l { font-size: 9.5pt; color: #6b7280; text-transform: uppercase; letter-spacing: .06em; }
  .legendbox { margin-top: 22px; font-size: 10pt; color: #4b5563; display: flex; gap: 18px; flex-wrap: wrap; }
  .sw { display: inline-block; width: 11px; height: 11px; border-radius: 3px; vertical-align: -1px; margin-right: 5px; }
  h2 { margin: 0; font-size: 20pt; }
  h3 { font-size: 11pt; text-transform: uppercase; letter-spacing: .06em; color: #374151; margin: 18px 0 8px; }
  h3 .sub { text-transform: none; letter-spacing: 0; color: #9ca3af; font-weight: 500; font-size: 9.5pt; margin-left: 6px; }
  .eyebrow { font-size: 9.5pt; letter-spacing: .12em; text-transform: uppercase; color: #6b7280; }
  .month { page-break-before: always; }
  .mhead { display: flex; justify-content: space-between; align-items: flex-end; background: #10141f; color: #fff; border-bottom: 3px solid #dc2626; border-radius: 10px; padding: 14px 20px; }
  .mhead .eyebrow { color: #9ca3af; } .mhead-right { color: #9ca3af; font-size: 10pt; }
  .kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-top: 14px; }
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
  .donut { display: flex; gap: 22px; align-items: center; } .donut svg { width: 140px; height: 140px; flex: none; }
  .dn { font-size: 20px; font-weight: 700; fill: #111827; } .dl { font-size: 9px; fill: #6b7280; }
  .legend { display: flex; flex-direction: column; gap: 5px; font-size: 10pt; } .legend.wrap { flex-direction: row; flex-wrap: wrap; gap: 6px 16px; margin-top: 6px; font-size: 9pt; }
  .lg i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 7px; vertical-align: -1px; }
  svg.line { width: 100%; height: auto; } .ax { font-size: 10.5px; fill: #6b7280; } .bv { font-size: 12px; font-weight: 700; }
  .quotes { display: flex; flex-direction: column; gap: 6px; }
  .q { border-left: 3px solid #d1d5db; background: #f9fafb; border-radius: 0 6px 6px 0; padding: 7px 11px; font-size: 10pt; color: #374151; page-break-inside: avoid; white-space: pre-wrap; }
  .q.urgent { border-left-color: #dc2626; background: #fef2f2; }
  .tag { display: inline-block; font-size: 8pt; font-weight: 700; color: #dc2626; border: 1px solid #fecaca; border-radius: 4px; padding: 0 5px; margin-right: 4px; }
  .group { margin: 8px 0 12px; page-break-inside: avoid; } .g-head { font-size: 9.5pt; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: #4b5563; margin-bottom: 5px; }
  .pb { page-break-before: always; }
  .tbl { width: 100%; border-collapse: collapse; font-size: 10pt; margin-top: 8px; }
  .tbl th { text-align: left; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .05em; color: #6b7280; padding: 6px 8px; border-bottom: 2px solid #e5e7eb; }
  .tbl td { padding: 6px 8px; border-bottom: 1px solid #eef0f3; } .tbl td.up { color: #16a34a; font-weight: 700; } .tbl td.down { color: #dc2626; font-weight: 700; } .tbl td.flat { color: #9ca3af; }
  .tbl tr.tot td { background: #f9fafb; font-weight: 600; }
  .card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 14px 16px; margin-top: 12px; page-break-inside: avoid; }
  .appendix .mhead { background: #3b0a0a; }
</style></head><body>
<section class="cover">
  <div class="band">
    <div class="eyebrow" style="color:#9ca3af">K-Brands · Team Pulse</div>
    <h1>How the team feels</h1>
    <p>${monthName(first.cycle)} – ${monthName(last.cycle)} · month-by-month report · generated ${generatedAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
  </div>
  <div class="facts">
    <div class="fact"><div class="n">${months.length}</div><div class="l">months</div></div>
    <div class="fact"><div class="n">${months.reduce((s, m) => s + m.count, 0)}</div><div class="l">responses</div></div>
    <div class="fact"><div class="n">${visible.reduce((s, m) => s + m.comments.length, 0)}</div><div class="l">comments</div></div>
    <div class="fact"><div class="n">${visible.reduce((s, m) => s + m.concerns.length, 0)}</div><div class="l">private concerns</div></div>
  </div>
  <div class="legendbox"><span><i class="sw" style="background:#2b8a3e"></i>Strong (8–10)</span><span><i class="sw" style="background:#6aa63c"></i>Good (6–8)</span><span><i class="sw" style="background:#e0862f"></i>Okay (3–6)</span><span><i class="sw" style="background:#d6453d"></i>Weak (0–3)</span></div>
</section>
<section>
  <div class="mhead"><div><div class="eyebrow">Overview</div><h2>${months.length === 1 ? 'The month at a glance' : `${months.length} months at a glance`}</h2></div><div class="mhead-right">Scores out of 10</div></div>
  <div class="card"><h3 style="margin-top:0">Participation <span class="sub">responses as % of the team (${last.teamSize} people)</span></h3>${participationChart(months)}</div>
  <div class="card"><h3 style="margin-top:0">Every question, month by month</h3>${trendLines(months)}</div>
  <div class="card"><h3 style="margin-top:0">Scores table <span class="sub">trend = latest reported month minus first</span></h3>${summaryTable}</div>
</section>
${months.map((m) => monthSection(m, months, minResponses)).join('')}
${concernsAppendix(months)}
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
    return await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true, margin: { top: '14mm', right: '13mm', bottom: '16mm', left: '13mm' } });
  } finally {
    await browser.close();
  }
}
