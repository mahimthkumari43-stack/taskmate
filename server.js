require('dotenv').config();
const path = require('path'), crypto = require('crypto');
const express = require('express'), helmet = require('helmet'), cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit'), bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken');
const { DatabaseSync } = require('node:sqlite'); // built into Node 22.5+, nothing to install
const mail = require('./mailer'), { esc } = mail;

const PROD = process.env.NODE_ENV === 'production';
let SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET === 'change-me') {
  if (PROD) throw new Error('Set JWT_SECRET in your environment');
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('JWT_SECRET not set: using a temporary one (logins reset on restart).');
}

const db = new DatabaseSync(process.env.DB_PATH || path.join(__dirname, 'taskmate.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, theme TEXT NOT NULL DEFAULT 'light',
  notify_reminders INTEGER NOT NULL DEFAULT 1, notify_digest INTEGER NOT NULL DEFAULT 1, notify_weekly INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS tasks(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', due_date TEXT, due_time TEXT,
  category TEXT NOT NULL DEFAULT 'Personal', priority TEXT NOT NULL DEFAULT 'Medium',
  done INTEGER NOT NULL DEFAULT 0, completed_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_tasks_user_due ON tasks(user_id, due_date);
`);

const addCol = (t, c, d) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); };
addCol('users', 'tz', "TEXT NOT NULL DEFAULT 'UTC'"); addCol('users', 'token_version', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'last_digest', 'TEXT'); addCol('users', 'last_weekly', 'TEXT'); addCol('tasks', 'reminded', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE TABLE IF NOT EXISTS reset_tokens(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL)');
const validTz = z => { try { return typeof z === 'string' && !!new Intl.DateTimeFormat('en', { timeZone: z }); } catch { return false; } };
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const APP_URL = (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
const CATS = ['Work', 'Personal', 'Wellness'], PRIS = ['High', 'Medium', 'Low'];
const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/, MONTH = /^\d{4}-\d{2}$/, EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const strongPw = p => typeof p === 'string' && p.length >= 8 && p.length <= 128 && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);
const DUMMY = bcrypt.hashSync('x', 10);

const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(express.json({ limit: '50kb' }));
app.use(cookieParser());
// Reject cross-site state-changing requests
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && !req.is('application/json') && req.method !== 'DELETE') return bad(res, 'JSON required', 415);
  const o = req.get('origin');
  if (req.method !== 'GET' && o && new URL(o).host !== req.get('host')) return bad(res, 'Bad origin', 403);
  next();
});

const publicUser = u => ({ id: u.id, name: u.name, email: u.email, theme: u.theme, tz: u.tz,
  notifications: { reminders: !!u.notify_reminders, digest: !!u.notify_digest, weekly: !!u.notify_weekly } });
const task = t => ({ id: t.id, title: t.title, description: t.description, due_date: t.due_date, due_time: t.due_time,
  category: t.category, priority: t.priority, done: !!t.done, completed_at: t.completed_at });

function login(res, uid, remember) {
  const days = remember ? 30 : 1;
  res.cookie('token', jwt.sign({ uid, tv: db.prepare('SELECT token_version tv FROM users WHERE id=?').get(uid).tv }, SECRET, { expiresIn: `${days}d` }),
    { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: days * 864e5 });
}
function auth(req, res, next) {
  let p; try { p = jwt.verify(req.cookies.token, SECRET); } catch { return bad(res, 'Please log in', 401); }
  const u = db.prepare('SELECT token_version tv FROM users WHERE id=?').get(p.uid);
  if (!u || u.tv !== (p.tv || 0)) return bad(res, 'Please log in', 401);
  req.uid = p.uid; next();
}
const authLimit = rateLimit({ windowMs: 15 * 60e3, max: 20, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again in a few minutes.' } });

// ---------- Auth ----------
app.post('/api/signup', authLimit, (req, res) => {
  const name = str(req.body.name, 80), email = str(req.body.email, 200).toLowerCase(), pw = req.body.password;
  if (!name) return bad(res, 'Please enter your name');
  if (!EMAIL.test(email)) return bad(res, 'Please enter a valid email');
  if (!strongPw(pw)) return bad(res, 'Use at least 8 characters, with a number and a symbol');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return bad(res, 'An account with this email already exists', 409);
  const id = db.prepare('INSERT INTO users(name,email,password_hash) VALUES(?,?,?)').run(name, email, bcrypt.hashSync(pw, 12)).lastInsertRowid;
  login(res, id, false);
  res.status(201).json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)));
});
app.post('/api/login', authLimit, (req, res) => {
  const email = str(req.body.email, 200).toLowerCase(), pw = typeof req.body.password === 'string' ? req.body.password : '';
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const ok = bcrypt.compareSync(pw, u ? u.password_hash : DUMMY);
  if (!u || !ok) return bad(res, 'Email or password is incorrect', 401);
  login(res, u.id, !!req.body.remember);
  res.json(publicUser(u));
});
app.post('/api/logout', (req, res) => { res.clearCookie('token'); res.json({ ok: true }); });

// ---------- Password reset ----------
app.post('/api/forgot', authLimit, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(str(req.body.email, 200).toLowerCase());
  res.json({ ok: true }); // same answer whether or not the account exists
  if (!u) return;
  (async () => {
    const tok = crypto.randomBytes(32).toString('hex');
    db.prepare('DELETE FROM reset_tokens WHERE user_id=?').run(u.id);
    db.prepare('INSERT INTO reset_tokens VALUES(?,?,?)').run(sha(tok), u.id, Date.now() + 36e5);
    const link = `${APP_URL}/reset.html?token=${tok}`;
    await mail.send(u.email, 'Reset your TaskMate password',
      `<p>Hi ${esc(u.name)},</p><p><a href="${link}">Set a new password</a>. This link works for one hour. If you didn’t ask for it, you can ignore this email.</p>`,
      `Hi ${u.name},\n\nSet a new password (valid for 1 hour): ${link}\n\nIf you didn’t ask for this, ignore this email.`);
  })().catch(e => console.error('reset email failed:', e.message));
});
app.post('/api/reset', authLimit, (req, res) => {
  const { token, password } = req.body;
  if (typeof token !== 'string') return bad(res, 'This link is invalid or has expired');
  if (!strongPw(password)) return bad(res, 'Use at least 8 characters, with a number and a symbol');
  const r = db.prepare('SELECT * FROM reset_tokens WHERE token_hash=?').get(sha(token));
  if (!r || r.expires_at < Date.now()) return bad(res, 'This link is invalid or has expired. Please request a new one.');
  db.prepare('UPDATE users SET password_hash=?, token_version=token_version+1 WHERE id=?').run(bcrypt.hashSync(password, 12), r.user_id);
  db.prepare('DELETE FROM reset_tokens WHERE user_id=?').run(r.user_id);
  res.json({ ok: true });
});

// ---------- Profile & preferences ----------
app.get('/api/me', auth, (req, res) => res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.uid))));
app.patch('/api/me', auth, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.uid), b = req.body;
  const name = b.name === undefined ? u.name : str(b.name, 80);
  const email = b.email === undefined ? u.email : str(b.email, 200).toLowerCase();
  if (!name) return bad(res, 'Name can’t be empty');
  if (!EMAIL.test(email)) return bad(res, 'Please enter a valid email');
  const clash = db.prepare('SELECT 1 FROM users WHERE email=? AND id<>?').get(email, req.uid);
  if (clash) return bad(res, 'That email is already in use', 409);
  const theme = ['light', 'dark'].includes(b.theme) ? b.theme : u.theme, n = b.notifications || {};
  const tz = validTz(b.tz) ? b.tz : u.tz;
  const flag = (k, cur) => (typeof n[k] === 'boolean' ? +n[k] : cur);
  db.prepare('UPDATE users SET name=?,email=?,theme=?,tz=?,notify_reminders=?,notify_digest=?,notify_weekly=? WHERE id=?')
    .run(name, email, theme, tz, flag('reminders', u.notify_reminders), flag('digest', u.notify_digest), flag('weekly', u.notify_weekly), req.uid);
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.uid)));
});
app.post('/api/me/password', authLimit, auth, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.uid), { current, next } = req.body;
  if (typeof current !== 'string' || !bcrypt.compareSync(current, u.password_hash)) return bad(res, 'Current password is incorrect', 403);
  if (!strongPw(next)) return bad(res, 'Use at least 8 characters, with a number and a symbol');
  db.prepare('UPDATE users SET password_hash=?, token_version=token_version+1 WHERE id=?').run(bcrypt.hashSync(next, 12), req.uid);
  login(res, req.uid, false); // signs out other devices, keeps this one
  res.json({ ok: true });
});

// ---------- Tasks ----------
function filters(q, uid) {
  const w = ['user_id=?'], a = [uid];
  if (q.status === 'open') w.push('done=0'); else if (q.status === 'done') w.push('done=1');
  if (CATS.includes(q.category)) { w.push('category=?'); a.push(q.category); }
  if (typeof q.q === 'string' && q.q.trim()) { w.push("title LIKE ? ESCAPE '\\'"); a.push('%' + q.q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&') + '%'); }
  if (DATE.test(q.from)) { w.push('due_date>=?'); a.push(q.from); }
  if (DATE.test(q.to)) { w.push('due_date<=?'); a.push(q.to); }
  if (MONTH.test(q.month)) { w.push('substr(completed_at,1,7)=?'); a.push(q.month); }
  return [w.join(' AND '), a];
}
app.get('/api/tasks', auth, (req, res) => {
  const [where, args] = filters(req.query, req.uid);
  const total = db.prepare(`SELECT COUNT(*) c FROM tasks WHERE ${where}`).get(...args).c;
  const order = req.query.status === 'done' ? 'completed_at DESC' : 'due_date IS NULL, due_date, due_time IS NULL, due_time, id';
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 1), 500), page = Math.max(parseInt(req.query.page) || 1, 1);
  const items = db.prepare(`SELECT * FROM tasks WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit);
  res.json({ items: items.map(task), total, page, limit });
});
app.get('/api/tasks/:id', auth, (req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id=? AND user_id=?').get(req.params.id, req.uid);
  t ? res.json(task(t)) : bad(res, 'Task not found', 404);
});
app.get('/api/stats', auth, (req, res) => {
  const c = db.prepare('SELECT COUNT(*) total, COALESCE(SUM(done),0) done FROM tasks WHERE user_id=?').get(req.uid);
  const month = MONTH.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  const m = db.prepare('SELECT COUNT(*) c FROM tasks WHERE user_id=? AND done=1 AND substr(completed_at,1,7)=?').get(req.uid, month).c;
  res.json({ total: c.total, done: c.done, pending: c.total - c.done, monthDone: m });
});
function validate(b, partial) {
  const out = {};
  if (!partial || b.title !== undefined) { out.title = str(b.title, 200); if (!out.title) return { error: 'Please give your task a title' }; }
  if (b.description !== undefined) out.description = str(b.description, 500);
  if (b.due_date !== undefined) { if (b.due_date && !DATE.test(b.due_date)) return { error: 'Invalid date' }; out.due_date = b.due_date || null; }
  if (b.due_time !== undefined) { if (b.due_time && !TIME.test(b.due_time)) return { error: 'Invalid time' }; out.due_time = b.due_time || null; }
  if (b.category !== undefined) { if (!CATS.includes(b.category)) return { error: 'Invalid category' }; out.category = b.category; }
  if (b.priority !== undefined) { if (!PRIS.includes(b.priority)) return { error: 'Invalid priority' }; out.priority = b.priority; }
  if (b.done !== undefined) { out.done = b.done ? 1 : 0; out.completed_at = b.done ? new Date().toISOString() : null; }
  if (b.due_date !== undefined || b.due_time !== undefined) out.reminded = 0;
  return { out };
}
app.post('/api/tasks', auth, (req, res) => {
  const { out, error } = validate(req.body, false); if (error) return bad(res, error);
  const id = db.prepare(`INSERT INTO tasks(user_id,title,description,due_date,due_time,category,priority,done,completed_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(req.uid, out.title, out.description || '', out.due_date || null, out.due_time || null,
    out.category || 'Personal', out.priority || 'Medium', out.done || 0, out.completed_at || null).lastInsertRowid;
  res.status(201).json(task(db.prepare('SELECT * FROM tasks WHERE id=?').get(id)));
});
app.delete('/api/tasks/completed', auth, (req, res) => {
  const r = db.prepare('DELETE FROM tasks WHERE user_id=? AND done=1').run(req.uid);
  res.json({ deleted: r.changes });
});
app.patch('/api/tasks/:id', auth, (req, res) => {
  const { out, error } = validate(req.body, true); if (error) return bad(res, error);
  const keys = Object.keys(out); if (!keys.length) return bad(res, 'Nothing to update');
  const r = db.prepare(`UPDATE tasks SET ${keys.map(k => k + '=?').join(',')} WHERE id=? AND user_id=?`).run(...keys.map(k => out[k]), req.params.id, req.uid);
  if (!r.changes) return bad(res, 'Task not found', 404);
  res.json(task(db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id)));
});
app.delete('/api/tasks/:id', auth, (req, res) => {
  const r = db.prepare('DELETE FROM tasks WHERE id=? AND user_id=?').run(req.params.id, req.uid);
  r.changes ? res.json({ ok: true }) : bad(res, 'Task not found', 404);
});

app.use('/api', (req, res) => bad(res, 'Not found', 404));
app.use((err, req, res, next) => { console.error(err); bad(res, 'Something went wrong', 500); });
app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));

const port = process.env.PORT || 3000;
app.listen(port, () => { console.log(`TaskMate running at http://localhost:${port}`); require('./jobs').start(db); });
