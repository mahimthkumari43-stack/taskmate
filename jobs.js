// Background jobs: due-soon reminders, daily digest (8am), weekly summary (Mondays 8am), in each user's own timezone.
const { send, esc } = require('./mailer');
const APP = (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');

function fmt(tz, d = new Date()) {
  const opts = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' };
  let f; try { f = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: tz }); } catch { f = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: 'UTC' }); }
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, wd: p.weekday };
}
const key = p => `${p.date} ${p.time}`;
const li = t => `<li>${esc(t.title)} <span style="color:#89727c">· ${esc(t.category)}${t.due_time ? ' · ' + t.due_time : ''}</span></li>`;
const tx = t => `- ${t.title} (${t.category}${t.due_time ? ', ' + t.due_time : ''})`;
const wrap = (h, inner) => `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#fffaf9;color:#49343e">
<h2 style="color:#b74f73;margin:0 0 12px">${h}</h2>${inner}
<p style="margin-top:24px"><a href="${APP}/dashboard.html" style="color:#b74f73">Open TaskMate</a></p>
<p style="font-size:11px;color:#89727c">You can change these emails any time in Settings.</p></div>`;

async function forUser(db, u) {
  const now = fmt(u.tz);
  if (u.notify_reminders) {
    const lo = key(fmt(u.tz, new Date(Date.now() - 2 * 36e5))), hi = key(fmt(u.tz, new Date(Date.now() + 36e5)));
    const due = db.prepare(`SELECT * FROM tasks WHERE user_id=? AND done=0 AND reminded=0 AND due_date IS NOT NULL
      AND (due_date||' '||COALESCE(due_time,'09:00')) BETWEEN ? AND ? ORDER BY due_date, due_time`).all(u.id, lo, hi);
    if (due.length) {
      await send(u.email, due.length === 1 ? `Reminder: ${due[0].title}` : `${due.length} tasks coming up`,
        wrap('A gentle reminder', `<p>Hi ${esc(u.name.split(' ')[0])}, these are coming up soon:</p><ul>${due.map(li).join('')}</ul>`),
        `Hi ${u.name.split(' ')[0]}, these are coming up soon:\n${due.map(tx).join('\n')}\n\n${APP}/dashboard.html`);
      db.prepare(`UPDATE tasks SET reminded=1 WHERE id IN (${due.map(() => '?').join(',')})`).run(...due.map(t => t.id));
    }
  }
  if (u.notify_digest && u.last_digest !== now.date && now.time >= '08:00' && now.time < '12:00') {
    const todo = db.prepare('SELECT * FROM tasks WHERE user_id=? AND done=0 AND due_date=? ORDER BY due_time IS NULL, due_time').all(u.id, now.date);
    if (todo.length) await send(u.email, `Your day: ${todo.length} task${todo.length > 1 ? 's' : ''} today`,
      wrap('Good morning ☀', `<p>Here’s what’s on your plate today:</p><ul>${todo.map(li).join('')}</ul>`),
      `Here’s what’s on your plate today:\n${todo.map(tx).join('\n')}\n\n${APP}/dashboard.html`);
    db.prepare('UPDATE users SET last_digest=? WHERE id=?').run(now.date, u.id);
  }
  if (u.notify_weekly && now.wd === 'Mon' && u.last_weekly !== now.date && now.time >= '08:00' && now.time < '12:00') {
    const since = new Date(Date.now() - 7 * 864e5).toISOString(), end = fmt(u.tz, new Date(Date.now() + 7 * 864e5)).date;
    const done = db.prepare('SELECT COUNT(*) c FROM tasks WHERE user_id=? AND done=1 AND completed_at>=?').get(u.id, since).c;
    const next = db.prepare('SELECT * FROM tasks WHERE user_id=? AND done=0 AND due_date BETWEEN ? AND ? ORDER BY due_date, due_time').all(u.id, now.date, end);
    await send(u.email, `Your week: ${done} little win${done === 1 ? '' : 's'}`,
      wrap('Your weekly summary', `<p>You finished <b>${done}</b> task${done === 1 ? '' : 's'} last week. Nicely done!</p>${next.length ? `<p>Coming up this week:</p><ul>${next.map(li).join('')}</ul>` : ''}`),
      `You finished ${done} task(s) last week.\n${next.length ? 'Coming up this week:\n' + next.map(tx).join('\n') : ''}\n\n${APP}/dashboard.html`);
    db.prepare('UPDATE users SET last_weekly=? WHERE id=?').run(now.date, u.id);
  }
}
function start(db) {
  const tick = async () => {
    try {
      for (const u of db.prepare('SELECT * FROM users WHERE notify_reminders=1 OR notify_digest=1 OR notify_weekly=1').all()) {
        try { await forUser(db, u); } catch (e) { console.error('notification job failed for user', u.id, e.message); }
      }
    } catch (e) { console.error('notification job error', e.message); }
  };
  setTimeout(tick, 10e3); setInterval(tick, 5 * 60e3);
}
module.exports = { start };
