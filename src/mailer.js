import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import { db } from './db.js';
import { windowState } from './cycle.js';
import {
  googleAvailable, googleConnected, getSetting,
  accessToken as googleAccessToken, exchangeCode, disconnect,
} from './google.js';

// Two ways to send, checked in this order:
//  1. Connected Google account (recommended — zero mail-server access needed):
//     one "Connect Google" click grants gmail.send (+ Sheets for the data
//     mirror); sending goes through the Gmail API as that person.
//  2. Classic SMTP via .env, for whenever a real sending account exists.
const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM, APP_URL } = process.env;

export function smtpConfigured() {
  return !!(SMTP_HOST && SMTP_USER && SMTP_PASS);
}
export function gmailStatus() {
  return {
    available: googleAvailable(),
    connected: googleConnected(),
    user: getSetting('gmail_user') || process.env.GMAIL_USER || null,
  };
}
export function mailConfigured() {
  return smtpConfigured() || gmailStatus().connected;
}

export const gmailExchangeCode = exchangeCode;
export const gmailDisconnect = disconnect;

const b64url = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Raw RFC 2822 message for the Gmail API. Text + HTML alternatives; with
// attachments ([{ filename, content: Buffer, contentType }]) the alternative
// part is wrapped in multipart/mixed.
export function buildMime({ from, to, subject, text, html, attachments = [] }) {
  const alt = 'tp-' + crypto.randomBytes(8).toString('hex');
  const toLine = Array.isArray(to) ? to.join(', ') : to;
  const altPart = [
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(text).toString('base64'),
    `--${alt}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html).toString('base64'),
    `--${alt}--`,
  ];
  const head = [
    `From: ${from}`,
    `To: ${toLine}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'MIME-Version: 1.0',
  ];
  if (!attachments.length) return [...head, ...altPart, ''].join('\r\n');
  const mixed = 'tpm-' + crypto.randomBytes(8).toString('hex');
  const lines = [...head, `Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, ...altPart];
  for (const a of attachments) {
    const name = String(a.filename || 'attachment').replace(/"/g, '');
    lines.push(
      `--${mixed}`,
      `Content-Type: ${a.contentType || 'application/octet-stream'}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(a.content).toString('base64').replace(/(.{76})/g, '$1\r\n'),
    );
  }
  lines.push(`--${mixed}--`, '');
  return lines.join('\r\n');
}

async function gmailSend(msg) {
  const token = await googleAccessToken();
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: b64url(buildMime(msg)) }),
  });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    throw new Error(d.error?.message || `Gmail send failed (HTTP ${r.status})`);
  }
}

// --- SMTP fallback ---

let transporter = null;
function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(SMTP_PORT || 587),
      secure: Number(SMTP_PORT) === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
  }
  return transporter;
}

function fromAddress() {
  if (MAIL_FROM) return MAIL_FROM;
  const g = gmailStatus();
  if (g.connected && g.user) return `Team Pulse <${g.user}>`;
  return SMTP_USER;
}

async function deliver(msg) {
  if (gmailStatus().connected) return gmailSend(msg);
  if (smtpConfigured()) {
    return getTransporter().sendMail({
      from: msg.from, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text,
      attachments: (msg.attachments || []).map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
    });
  }
  throw new Error('Email is not connected yet. Click "Connect Gmail" on the dashboard (or set SMTP_* in .env).');
}

// The monthly management report: short summary in the body, the full PDF
// attached. Goes to management only, never to the roster.
// Minimal, table-based (email clients), plain punctuation: no long dashes.
export async function sendReport({ to, cycle, pdf, headline = null, test = false }) {
  const [y, m] = cycle.split('-').map(Number);
  const month = new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const subject = `Team Pulse: ${month} report${test ? ' (test)' : ''}`;
  const filename = `Team Pulse ${month}.pdf`;
  const h = headline;
  const moodColor = (v) => (v <= 3 ? '#d6453d' : v <= 6 ? '#e0862f' : v <= 8 ? '#6aa63c' : '#2b8a3e');
  const partColor = h ? (h.participation >= 70 ? '#2b8a3e' : h.participation >= 40 ? '#e0862f' : '#d6453d') : '#2563eb';
  const tile = (value, label, color) => `<td width="33%" align="center" style="padding:14px 6px;background:#ffffff;border:1px solid #e6e9f2;border-top:3px solid ${color};border-radius:12px;">
      <div style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:26px;font-weight:700;line-height:1;color:${color};">${value}</div>
      <div style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8a90a3;margin-top:6px;">${label}</div></td>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${subject}</title></head>
<body style="margin:0;padding:0;background:#f4f8fd;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f8fd;"><tr><td align="center" style="padding:28px 14px;">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;">
  <tr><td style="background:#10141f;border-radius:14px 14px 0 0;padding:26px 28px 22px;">
    <div style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#8a90a3;">K-Brands · Team Pulse</div>
    <div style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:28px;font-weight:700;color:#ffffff;margin-top:6px;letter-spacing:-.01em;">${month}</div>
    <div style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:14px;color:#c7cbd6;margin-top:4px;">How the team feels this month</div>
  </td></tr>
  <tr><td style="height:3px;background:#dc2626;"></td></tr>
  <tr><td style="background:#ffffff;border:1px solid #e6e9f2;border-top:0;border-radius:0 0 14px 14px;padding:22px 28px 26px;">
    ${test ? `<div style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:12px;color:#7a4f00;background:#fff4e5;border:1px solid #f3c76b;border-radius:8px;padding:8px 12px;margin-bottom:16px;">Test send. The real one goes out by itself after each month closes.</div>` : ''}
    ${h ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      ${tile(String(h.responses), 'responses', partColor)}<td width="10"></td>
      ${tile(h.participation + '%', 'of the team', partColor)}<td width="10"></td>
      ${h.visible && h.mood != null ? tile(h.mood.toFixed(1), 'mood out of 10', moodColor(h.mood)) : tile('n/a', 'mood', '#c3cad6')}
    </tr></table>` : ''}
    ${h && h.visible && h.strongest && h.weakest ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;"><tr>
      <td width="50%" style="padding:10px 12px;background:#f0fdf4;border-radius:10px;font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;"><div style="font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#4b5563;">Strongest</div><div style="font-size:13px;font-weight:700;color:#14532d;margin-top:2px;">${h.strongest.label}</div><div style="font-size:12px;color:#166534;">${h.strongest.v.toFixed(1)}/10</div></td>
      <td width="10"></td>
      <td width="50%" style="padding:10px 12px;background:#fef2f2;border-radius:10px;font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;"><div style="font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#4b5563;">Weakest</div><div style="font-size:13px;font-weight:700;color:#7f1d1d;margin-top:2px;">${h.weakest.label}</div><div style="font-size:12px;color:#991b1b;">${h.weakest.v.toFixed(1)}/10</div></td>
    </tr></table>` : ''}
    ${h && !h.visible ? `<p style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:14px;line-height:1.6;color:#374151;margin:16px 0 0;">Not enough responses to show results this month. Scores and comments appear only once 5 people have answered, so no one can be singled out.</p>` : ''}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px;"><tr><td style="padding:12px 14px;background:#eef3fd;border-radius:10px;font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:14px;color:#1e3a8a;">
      📎 <b>Full report attached (PDF)</b>: scores, blockers, motivation, every comment, and the private concerns for ${month}.
    </td></tr></table>
    <p style="font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;font-size:11.5px;color:#8a90a3;margin:18px 0 0;">Management only. Anonymous by design: nothing in the report can be traced to a person.</p>
  </td></tr>
</table></td></tr></table></body></html>`;
  const text = `Team Pulse: ${month} report${test ? ' (test)' : ''}\n\nHow the team feels this month.\n${h ? `Responses: ${h.responses} (${h.participation}% of the team)${h.visible && h.mood != null ? ` · Mood: ${h.mood.toFixed(1)}/10` : ''}\n` : ''}\nFull report attached (PDF). Management only. Anonymous by design.`;
  await deliver({
    from: fromAddress(), to: Array.isArray(to) ? to : [to], subject, html, text,
    attachments: [{ filename, content: pdf, contentType: 'application/pdf' }],
  });
}

export function baseUrl() {
  return (APP_URL || 'http://localhost:8080').replace(/\/$/, '');
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Mint a fresh single-use token. The raw value exists only in the email we
// are about to send; the DB keeps the hash.
function mintToken(cycle) {
  const t = crypto.randomBytes(16).toString('base64url');
  db.prepare('INSERT INTO tokens (token_hash, cycle) VALUES (?, ?)').run(sha256(t), cycle);
  return t;
}

// Cute animated HTML email. Email-client reality: layout is table-based with
// inline styles (works everywhere); the floating emoji + fade-in animations
// run in Apple Mail / iOS Mail and degrade to a static (still cute) email in
// Gmail and Outlook, which ignore <style> keyframes.
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// `notice` (optional) is printed at the top of the card — used when invites
// have to be re-issued, so the team knows why a second email arrived.
export function renderInviteEmail({ link, closes, notice = null }) {
  const closesText = closes
    ? new Date(closes).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'long' })
    : null;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  @keyframes tp-bob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-6px); } }
  @keyframes tp-rise { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
  @keyframes tp-wiggle { 0%,100% { transform: rotate(-2deg); } 50% { transform: rotate(2deg); } }
  .tp-bob { animation: tp-bob 3s ease-in-out infinite; display: inline-block; }
  .tp-card { animation: tp-rise .7s cubic-bezier(.22,1,.36,1) both; }
  .tp-card2 { animation: tp-rise .7s cubic-bezier(.22,1,.36,1) .15s both; }
  .tp-btn:hover { filter: brightness(1.08); }
  .tp-badge { animation: tp-wiggle 2.6s ease-in-out infinite; display: inline-block; }
</style>
</head>
<body style="margin:0;padding:0;background-color:#f8f6f2;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f8f6f2;padding:28px 12px;">
<tr><td align="center">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;">

    <tr><td align="center" style="padding-bottom:18px;">
      <span class="tp-bob" style="font-size:44px;">📮</span>
      <h1 style="margin:10px 0 0;font-family:'Baloo 2','Trebuchet MS',Arial,sans-serif;font-size:27px;color:#34323b;">
        Your monthly pulse is open!
      </h1>
      <p style="margin:6px 0 0;font-family:'Nunito',Arial,sans-serif;font-size:15px;color:#6d6b78;">
        3 minutes · totally anonymous · ${closesText ? `closes ${closesText}` : 'closes in 48 hours'}
      </p>
    </td></tr>

    <tr><td class="tp-card" style="background-color:#fffefc;border:1px solid #e6e5ef;border-radius:22px;padding:28px;box-shadow:0 10px 30px rgba(84,87,214,0.08);">
      ${notice ? `<p style="margin:0 0 16px;padding:12px 14px;background-color:#fff4e5;border:1px solid #f3c76b;border-radius:12px;font-family:'Nunito',Arial,sans-serif;font-size:14px;line-height:1.5;color:#7a4f00;">
        ${escHtml(notice)}
      </p>` : ''}
      <p style="margin:0 0 14px;font-family:'Nunito',Arial,sans-serif;font-size:16px;line-height:1.6;color:#34323b;">
        Hey! 👋 It's that time of the month — tell us how work <em>actually</em> feels right now.
        Workload, meetings, tools, anything bothering you. Management reads every single word.
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 14px;background-color:#edeafb;border-radius:14px;width:100%;">
        <tr><td style="padding:12px 16px;font-family:'Nunito',Arial,sans-serif;font-size:13.5px;line-height:1.55;color:#4a4860;">
          🔒 <strong>This link is yours alone and 100% anonymous.</strong> Once you submit, it's only
          marked "used" — nothing connects it to your answers. Ever.
        </td></tr>
      </table>
      <table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:8px auto 6px;">
        <tr><td align="center" style="border-radius:999px;background:linear-gradient(135deg,#8a8df2,#5457d6);background-color:#5457d6;">
          <a class="tp-btn" href="${link}" style="display:inline-block;padding:14px 34px;font-family:'Baloo 2','Trebuchet MS',Arial,sans-serif;font-size:17px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px;">
            Take the pulse&nbsp;&nbsp;→
          </a>
        </td></tr>
      </table>
      ${closesText ? `<p style="margin:12px 0 0;text-align:center;font-family:'Nunito',Arial,sans-serif;font-size:13px;color:#9a97a6;">
        <span class="tp-badge">⏰</span> Closes ${closesText}
      </p>` : ''}
    </td></tr>

    <tr><td class="tp-card2" style="padding-top:16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td width="33%" align="center" style="background-color:#e2eefc;border-radius:16px;padding:12px 6px;font-family:'Nunito',Arial,sans-serif;font-size:12.5px;color:#4a4860;">🎯<br><strong>6 sliders</strong></td>
          <td width="8">&nbsp;</td>
          <td width="33%" align="center" style="background-color:#dcf3e7;border-radius:16px;padding:12px 6px;font-family:'Nunito',Arial,sans-serif;font-size:12.5px;color:#4a4860;">💬<br><strong>Say anything</strong></td>
          <td width="8">&nbsp;</td>
          <td width="33%" align="center" style="background-color:#ffeadb;border-radius:16px;padding:12px 6px;font-family:'Nunito',Arial,sans-serif;font-size:12.5px;color:#4a4860;">🕵️<br><strong>Zero tracking</strong></td>
        </tr>
      </table>
    </td></tr>

    <tr><td align="center" style="padding-top:20px;font-family:'Nunito',Arial,sans-serif;font-size:12px;color:#9a97a6;line-height:1.6;">
      Team Pulse · anonymous by design<br>
      Your voice shapes next month's one committed action ✊
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>`;
}

function inviteText(link, closes, notice = null) {
  return `${notice ? notice + '\n\n' : ''}Your monthly Team Pulse is open!\n\n3 minutes, totally anonymous. This single-use link is yours alone — once submitted it is only marked "used", nothing connects it to your answers.\n\nTake the pulse: ${link}\n${closes ? `\nCloses: ${new Date(closes).toLocaleString()}` : ''}`;
}

// Send one invite per address. The token→email pairing lives only inside this
// loop and is gone when it finishes — deliberately not logged, not stored.
// Per-email results carry ONLY delivery status (sent/failed), never the token.
export async function sendInvites(emails, { notice = null, cycle: forcedCycle = null } = {}) {
  // Mint for the LIVE month (windowState), not the calendar month: during a
  // cross-boundary reopen the two differ, and a token minted for the wrong one
  // would be rejected at the door. Callers that already hold the window pass
  // its cycle so the whole send is pinned to one month even if the window
  // expires mid-loop.
  const win = windowState();
  const cycle = forcedCycle || win.cycle;
  const closes = win.closes;
  const failed = [];
  const results = [];
  let sent = 0;
  for (const email of emails) {
    const raw = mintToken(cycle);
    const link = `${baseUrl()}/s/${raw}`;
    try {
      await deliver({
        from: fromAddress(),
        to: email,
        subject: '📮 Your monthly Team Pulse is open (3 min, anonymous)',
        html: renderInviteEmail({ link, closes, notice }),
        text: inviteText(link, closes, notice),
      });
      sent++;
      results.push({ email, ok: true });
    } catch (e) {
      // The email never went out, so retire its token — keeps "links sent" honest.
      db.prepare('DELETE FROM tokens WHERE token_hash = ? AND used = 0').run(sha256(raw));
      failed.push({ email, error: e.message });
      results.push({ email, ok: false, error: e.message });
    }
  }
  return { sent, failed, results };
}
