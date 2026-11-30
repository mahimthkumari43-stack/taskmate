const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = location.pathname.split('/').pop().replace('.html', '') || 'login';
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const applyTheme = t => { document.documentElement.dataset.theme = t; try { localStorage.setItem('theme', t); } catch {} };
const TODAY = iso(new Date()), I = 'images/icons/';
const parse = s => new Date(s + 'T00:00');
const t12 = t => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${(h + 11) % 12 + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const when = t => {
  if (!t.due_date) return 'No date';
  const d = t.due_date === TODAY ? 'Today' : t.due_date === iso(addDays(new Date(), 1)) ? 'Tomorrow'
    : parse(t.due_date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return t.due_time ? `${d}, ${t12(t.due_time)}` : d;
};

async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, { method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(d.error || 'Something went wrong'); e.status = r.status; throw e; }
  return d;
}
function say(el, text, ok) {
  let p = $('.js-msg', el.parentElement) || Object.assign(document.createElement('p'), { className: 'hint js-msg', role: 'alert' });
  p.textContent = text; p.style.color = ok ? 'var(--sage)' : 'var(--rose)'; el.after(p);
}
const flash = (btn, text) => { const o = btn.dataset.o || (btn.dataset.o = btn.textContent); btn.textContent = text; setTimeout(() => btn.textContent = o, 1500); };

/* ---------- forgot / reset password ---------- */
function eyes() { $$('.field').forEach(f => { const i = $('input', f); $('.eye', f).addEventListener('click', () => i.type = i.type === 'password' ? 'text' : 'password'); }); }
function recovery() {
  const form = $('form.form'), btn = $('button.btn', form), token = new URLSearchParams(location.search).get('token');
  eyes();
  if (page === 'reset' && !token) say(btn, 'This link is missing its token. Please request a new one.');
  form.addEventListener('submit', async e => {
    e.preventDefault(); btn.disabled = true;
    try {
      if (page === 'forgot') { await api('/forgot', 'POST', { email: $('#email').value }); say(btn, 'If that email has an account, a reset link is on its way. Check your inbox.', true); return; }
      if ($('#p1').value !== $('#p2').value) throw new Error('Passwords don’t match');
      await api('/reset', 'POST', { token, password: $('#p1').value });
      say(btn, 'Password updated! Taking you to log in…', true); setTimeout(() => location.href = 'login.html', 1500); return;
    } catch (err) { say(btn, err.message); }
    btn.disabled = false;
  });
}

/* ---------- auth pages ---------- */
async function authPage() {
  try { await api('/me'); location.replace('dashboard.html'); return; } catch {}
  const form = $('form.form'), btn = $('button.btn', form);
  form.addEventListener('submit', async e => {
    e.preventDefault(); btn.disabled = true;
    try {
      if (page === 'login') await api('/login', 'POST', { email: $('#email').value, password: $('#pw').value, remember: $('input[type=checkbox]').checked });
      else {
        if ($('#p1').value !== $('#p2').value) throw new Error('Passwords don’t match');
        await api('/signup', 'POST', { name: $('#n').value, email: $('#e').value, password: $('#p1').value });
      }
      location.href = 'dashboard.html';
    } catch (err) { say(btn, err.message); btn.disabled = false; }
  });
  eyes();
}

/* ---------- shared shell ---------- */
async function shell() {
  const me = await api('/me');
  applyTheme(me.theme);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && tz !== me.tz) api('/me', 'PATCH', { tz }).catch(() => {}); // lets reminders arrive at the right local time
  $$('.me b').forEach(e => e.textContent = me.name);
  $$('.profile b').forEach(e => e.textContent = me.name.split(' ')[0]);
  api('/stats').then(s => $$('.nav .count').forEach(e => e.textContent = s.pending));
  return me;
}

/* ---------- dashboard ---------- */
const priClass = t => t.done ? 'pri-done' : { High: 'pri-high', Medium: 'pri-med', Low: 'pri-low' }[t.priority];
const taskRow = t => `<div class="task${t.done ? ' done' : ''}" data-id="${t.id}"><span class="check${t.done ? ' on' : ''}" role="checkbox" aria-checked="${t.done}" tabindex="0">${t.done ? '✓' : ''}</span>
<div class="body"><div class="t"><a href="new-task.html?id=${t.id}">${esc(t.title)}</a></div><div class="meta"><span>${t.category}</span><span><img src="${I}calendar-sm.svg" alt="">${when(t)}</span></div></div>
<div class="pri"><span class="tag ${priClass(t)}">${t.done ? 'Done' : t.priority}</span><img class="more" src="${I}more.svg" alt="Delete task" style="cursor:pointer"></div></div>`;
async function dashboard(me) {
  const first = me.name.split(' ')[0];
  $('.date').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  $('.head p:not(.date)').textContent = `Welcome back, ${first}. Let’s make a little progress today.`;
  const list = $('.sec-head').parentElement, anchor = $('.sec-head'), nextCard = $('.next').parentElement;
  async function load() {
    const [stats, today, soon] = await Promise.all([api('/stats'), api(`/tasks?from=${TODAY}&to=${TODAY}`),
      api(`/tasks?status=open&from=${iso(addDays(new Date(), 1))}&limit=2`)]);
    [stats.total, stats.done, stats.pending].forEach((v, i) => $$('.stat b')[i].textContent = v);
    $('.sec-head .tag').textContent = `${today.total} task${today.total === 1 ? '' : 's'}`;
    $$('.task', list).forEach(e => e.remove());
    anchor.insertAdjacentHTML('afterend', today.items.length ? today.items.map(taskRow).join('')
      : '<p class="muted" style="font-size:13px">Nothing planned for today. Add a little something?</p>');
    const done = today.items.filter(t => t.done).length;
    $('.big').firstChild.textContent = `${done} of ${today.total}`;
    $('.bar i').style.width = (today.total ? done / today.total * 100 : 0) + '%';
    $$('.next', nextCard).forEach(e => e.remove());
    nextCard.insertAdjacentHTML('beforeend', soon.items.length ? soon.items.map((t, i) =>
      `<div class="next${i ? ' b' : ''}"><i></i><div><b>${esc(t.title)}</b><span>${when(t)}</span></div></div>`).join('')
      : '<p class="muted" style="font-size:12px;margin-top:16px">Nothing coming up yet.</p>');
  }
  list.addEventListener('click', async e => {
    const row = e.target.closest('.task'); if (!row) return;
    if (e.target.closest('.check')) { await api('/tasks/' + row.dataset.id, 'PATCH', { done: !row.classList.contains('done') }); load(); }
    else if (e.target.closest('.more') && confirm('Delete this task?')) { await api('/tasks/' + row.dataset.id, 'DELETE'); load(); }
  });
  load();
}

/* ---------- new task / edit task ---------- */
async function newTask() {
  const form = $('form.card'), title = $('input.tx[required]', form), desc = $('textarea', form), date = $('input[type=date]', form),
    time = $('input[type=time]', form), cat = $('select', form), btn = $('button.cta', form);
  const prev = $('.eyebrow').closest('.card'), count = $('.hint', form), id = new URLSearchParams(location.search).get('id');
  const pri = () => ({ h: 'High', m: 'Medium', l: 'Low' }[$('input[name=p]:checked', form).id]);
  const refresh = () => {
    $('h3', prev).textContent = title.value || 'Something wonderful';
    $('.sub', prev).textContent = [cat.value, date.value ? 'Due ' + parse(date.value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'No due date', t12(time.value)].filter(Boolean).join(' · ');
    const tag = $('.tag', prev); tag.textContent = pri(); tag.className = 'tag ' + { High: 'pri-high', Medium: 'pri-med', Low: 'pri-low' }[pri()];
    count.textContent = `${desc.value.length} / 500`;
  };
  date.value = TODAY;
  if (id) {
    let t; try { t = await api('/tasks/' + id); } catch { return location.replace('dashboard.html'); }
    title.value = t.title; desc.value = t.description; date.value = t.due_date || ''; time.value = t.due_time || '';
    cat.value = t.category; $('#' + { High: 'h', Medium: 'm', Low: 'l' }[t.priority]).checked = true;
    $('.head h1').textContent = 'Update your plan.'; $('.head p').textContent = 'Change the details whenever life changes.'; btn.textContent = 'Save changes';
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'btn-o', textContent: 'Delete' });
    del.style.color = 'var(--rose)'; $('.form-foot .btn-o', form).before(del);
    del.onclick = async () => { if (confirm('Delete this task?')) { await api('/tasks/' + id, 'DELETE'); location.href = 'dashboard.html'; } };
  }
  form.addEventListener('input', refresh); refresh();
  form.addEventListener('submit', async e => {
    e.preventDefault(); btn.disabled = true;
    const body = { title: title.value, description: desc.value, due_date: date.value, due_time: time.value, category: cat.value, priority: pri() };
    try { await (id ? api('/tasks/' + id, 'PATCH', body) : api('/tasks', 'POST', body)); location.href = 'dashboard.html'; }
    catch (err) { say($('.form-foot', form), err.message); btn.disabled = false; }
  });
}

/* ---------- calendar ---------- */
async function calendar() {
  let cur = new Date(); cur.setDate(1);
  const grid = $('.cal'), [prev, next, today] = $$('.cal-head button');
  async function draw() {
    const first = new Date(cur), start = addDays(first, -((first.getDay() + 6) % 7)), end = addDays(start, 41);
    $('.cal-head h3').textContent = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const { items } = await api(`/tasks?from=${iso(start)}&to=${iso(end)}`);
    const by = {}; items.forEach(t => (by[t.due_date] ||= []).push(t));
    $$('.d', grid).forEach(e => e.remove());
    grid.insertAdjacentHTML('beforeend', Array.from({ length: 42 }, (_, i) => {
      const d = addDays(start, i), k = iso(d), ev = by[k] || [], inM = d.getMonth() === first.getMonth();
      return `<div class="d${inM ? '' : ' o'}${k === TODAY ? ' today' : ''}"><span>${d.getDate()}</span>
      ${ev.slice(0, 2).map(t => `<a class="e${t.category === 'Personal' ? ' p' : ''}" href="new-task.html?id=${t.id}" title="${esc(t.title)}">${esc(t.title)}</a>`).join('')}
      ${ev.length > 2 ? `<span class="more">+${ev.length - 2} more</span>` : ''}</div>`;
    }).join(''));
  }
  prev.onclick = () => { cur.setMonth(cur.getMonth() - 1); draw(); };
  next.onclick = () => { cur.setMonth(cur.getMonth() + 1); draw(); };
  today.onclick = () => { cur = new Date(); cur.setDate(1); draw(); };
  const upBox = $('.up').parentElement; $$('.up', upBox).forEach(e => e.remove());
  api(`/tasks?status=open&from=${TODAY}&limit=4`).then(({ items }) => upBox.insertAdjacentHTML('beforeend', items.length ? items.map(t => {
    const d = t.due_date ? parse(t.due_date) : null;
    return `<div class="up"><div class="dt">${d ? d.getDate() : '–'}<small>${d ? d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase() : ''}</small></div>
    <div><b>${esc(t.title)}</b><span>${[t12(t.due_time), t.category].filter(Boolean).join(' · ')}</span></div></div>`;
  }).join('') : '<p class="muted" style="font-size:12px;margin-top:20px">Nothing coming up.</p>'));
  draw();
}

/* ---------- completed ---------- */
async function completed() {
  const box = $('.crow').parentElement, [catBtn, monBtn, clearBtn] = $$('.filters .btn-o'), search = $('.filters .search input');
  const cats = ['All categories', 'Work', 'Personal', 'Wellness'], LIMIT = 6;
  let st = { q: '', c: 0, month: true, page: 1 }, timer;
  const stamp = s => { const d = new Date(s); return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`; };
  async function load() {
    const m = new Date().toISOString().slice(0, 7);
    const qs = new URLSearchParams({ status: 'done', page: st.page, limit: LIMIT, q: st.q });
    if (st.c) qs.set('category', cats[st.c]); if (st.month) qs.set('month', m);
    const [{ items, total }, stats] = await Promise.all([api('/tasks?' + qs), api('/stats?month=' + m)]);
    box.innerHTML = items.length ? items.map(t => `<div class="crow" data-id="${t.id}"><span class="check">✓</span>
      <div><div class="t">${esc(t.title)}</div><small>Completed ${stamp(t.completed_at)}</small></div>
      <span class="tag ${t.category.toLowerCase()}">${t.category}</span><button class="del" aria-label="Delete task"><img src="${I}delete.svg" alt=""></button></div>`).join('')
      : '<p class="muted" style="font-size:13px;margin-top:12px">No completed tasks here yet. You’ll get there.</p>';
    const pages = Math.max(1, Math.ceil(total / LIMIT)), pg = $('.pager');
    $('span', pg).textContent = `Showing ${items.length} of ${total} completed tasks`;
    $('b', pg).innerHTML = Array.from({ length: pages }, (_, i) => `<a href="#" data-p="${i + 1}"${i + 1 === st.page ? ' style="text-decoration:underline"' : ''}>${i + 1}</a>`).join(' ') + (st.page < pages ? ` <a href="#" data-p="${st.page + 1}">→</a>` : '');
    $('.card .sub').textContent = `${stats.monthDone} completed this month`;
    $('.win').firstChild.textContent = stats.monthDone;
  }
  box.addEventListener('click', async e => {
    const row = e.target.closest('.crow');
    if (row && e.target.closest('.del') && confirm('Delete this task?')) { await api('/tasks/' + row.dataset.id, 'DELETE'); load(); }
  });
  $('.pager').addEventListener('click', e => { const a = e.target.closest('[data-p]'); if (a) { e.preventDefault(); st.page = +a.dataset.p; load(); } });
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { st.q = search.value; st.page = 1; load(); }, 250); });
  catBtn.onclick = () => { st.c = (st.c + 1) % 4; catBtn.textContent = cats[st.c] + ' ⌄'; st.page = 1; load(); };
  monBtn.onclick = () => { st.month = !st.month; monBtn.textContent = (st.month ? 'This month' : 'All time') + ' ⌄'; st.page = 1; load(); };
  clearBtn.onclick = async () => { if (confirm('Clear all completed tasks? This can’t be undone.')) { await api('/tasks/completed', 'DELETE'); st.page = 1; load(); } };
  load();
}

/* ---------- settings ---------- */
async function settings(me) {
  const [name, email] = $$('.card:first-of-type input.tx'), editBtn = $('.avatar .btn-o');
  const [cur, nw, conf] = $$('form.card input.tx'), pwBtn = $$('button.cta').find(b => /Update password/.test(b.textContent));
  name.value = me.name; email.value = me.email; cur.value = ''; $('.avatar h3').textContent = me.name;
  editBtn.addEventListener('click', async e => {
    e.preventDefault();
    try { const u = await api('/me', 'PATCH', { name: name.value, email: email.value }); $('.avatar h3').textContent = u.name; $$('.me b').forEach(x => x.textContent = u.name); flash(editBtn, 'Saved ✓'); }
    catch (err) { say($('.avatar'), err.message); }
  });
  pwBtn.addEventListener('click', async () => {
    try {
      if (nw.value !== conf.value) throw new Error('New passwords don’t match');
      await api('/me/password', 'POST', { current: cur.value, next: nw.value });
      cur.value = nw.value = conf.value = ''; flash(pwBtn, 'Password updated ✓');
    } catch (err) { say(pwBtn.parentElement, err.message); }
  });
  const keys = ['reminders', 'digest', 'weekly'];
  $$('.sw').forEach((s, i) => {
    const set = on => { s.classList.toggle('on', on); s.setAttribute('aria-checked', on); };
    set(me.notifications[keys[i]]); s.tabIndex = 0;
    s.addEventListener('click', async () => { const on = !s.classList.contains('on'); set(on);
      try { await api('/me', 'PATCH', { notifications: { [keys[i]]: on } }); } catch { set(!on); } });
  });
  const seg = $$('.seg span'); seg.forEach((s, i) => { s.classList.toggle('on', seg[i].textContent.includes(me.theme === 'dark' ? 'Dark' : 'Light')); s.style.cursor = 'pointer';
    s.addEventListener('click', () => { seg.forEach(x => x.classList.remove('on')); s.classList.add('on'); applyTheme(i ? 'dark' : 'light'); api('/me', 'PATCH', { theme: i ? 'dark' : 'light' }); }); });
  $$('a[href="login.html"]').filter(a => /Log out/.test(a.textContent)).forEach(a => a.addEventListener('click', async e => {
    e.preventDefault(); await api('/logout', 'POST', {}); location.href = 'login.html'; }));
}

/* ---------- boot ---------- */
(async () => {
  if (page === 'login' || page === 'signup') return authPage();
  if (page === 'forgot' || page === 'reset') return recovery();
  try {
    const me = await shell();
    await { dashboard, 'new-task': newTask, calendar, completed, settings }[page]?.(me);
  } catch (e) { if (e.status === 401) location.replace('login.html'); else console.error(e); }
})();
