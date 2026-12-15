'use strict';
// Emanate's window: a static page. It holds nothing and reaches nothing on its
// own. Everything it shows arrives from the app through the small bridge in
// preload.js, and everything it can do is one of that bridge's functions.
// Opened in an ordinary browser, where there is no bridge, it stays blank.

(() => {
  const api = window.emanate;
  if (!api) return;

  const main = document.getElementById('main');
  const nav = document.getElementById('nav');
  const switchCard = document.getElementById('switch-card');
  const toastBox = document.getElementById('toast');
  const versionLabel = document.getElementById('version');
  // The system the window is on decides where the page keeps clear of the
  // system's own window buttons (see the stylesheet).
  const system = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform;
  document.documentElement.classList.add(/^mac/i.test(system) ? 'mac' : /^linux/i.test(system) ? 'linux' : 'windows');

  const ui = { pack: 'everyday', expanded: new Set(), armed: false, aiModels: null, aiOthers: null, aiNote: '', removeArmed: null };
  let state = null;

  // ---------- small helpers ----------

  const esc = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const int = (value) => Number(value) || 0;
  const plural = (n, word) => `${int(n)} ${word}${int(n) === 1 ? '' : 's'}`;
  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dayLabel = (day) => {
    const d = new Date(`${day}T12:00:00`);
    return d.toLocaleDateString([], { weekday: 'short', day: 'numeric' });
  };
  const hostOf = (url) => {
    try {
      const u = new URL(url);
      return { host: u.hostname.replace(/^www\./, ''), path: u.pathname === '/' ? '' : u.pathname };
    } catch {
      return { host: url, path: '' };
    }
  };
  const short = (url, max = 64) => (url.length > max ? `${url.slice(0, max - 1)}…` : url);

  let toastTimer = null;
  function toast(text, bad = false) {
    toastBox.textContent = text;
    toastBox.classList.toggle('bad', bad);
    toastBox.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastBox.classList.remove('show'), bad ? 5200 : 2600);
  }

  // ---------- icons ----------

  const icon = (body) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    overview: icon('<circle cx="8" cy="11" r="1.4" fill="currentColor" stroke="none"/><circle cx="8" cy="11" r="4"/><circle cx="8" cy="11" r="6.6" opacity=".55"/>'),
    personas: icon('<circle cx="5.5" cy="5.5" r="2.2"/><path d="M1.8 13.4c.5-2.4 1.9-3.7 3.7-3.7s3.2 1.3 3.7 3.7"/><circle cx="11.3" cy="6.2" r="1.7"/><path d="M10.6 9.9c1.9-.2 3.2 1 3.6 3.1"/>'),
    stats: icon('<path d="M2.2 13.4h11.6"/><path d="M3.6 13.4V9.2"/><path d="M7 13.4V5.6"/><path d="M10.4 13.4V7.6"/><path d="M13.8 13.4V3.4"/>'),
    effect: icon('<path d="M6.2 2.2h3.6"/><path d="M7 2.6v4L3.2 12a1.3 1.3 0 0 0 1.1 2h7.4a1.3 1.3 0 0 0 1.1-2L9 6.6v-4"/><path d="M5 10.6h6"/>'),
    price: icon('<path d="M2.4 2.4h5l6.2 6.2-5 5-6.2-6.2z"/><circle cx="5.4" cy="5.4" r="1.1"/>'),
    settings: icon('<circle cx="8" cy="8" r="2.1"/><path d="M8 1.9v1.6"/><path d="M8 12.5v1.6"/><path d="M1.9 8h1.6"/><path d="M12.5 8h1.6"/><path d="m3.7 3.7 1.1 1.1"/><path d="m11.2 11.2 1.1 1.1"/><path d="m12.3 3.7-1.1 1.1"/><path d="m4.8 11.2-1.1 1.1"/>'),
    log: icon('<path d="M3 4h10"/><path d="M3 7.4h10"/><path d="M3 10.8h6.4"/>'),
  };
  const NAV = [
    ['overview', 'Overview'],
    ['personas', 'Personas'],
    ['stats', 'Stats'],
    ['effect', 'Effect check'],
    ['price', 'Price check'],
    ['settings', 'Settings'],
    ['log', 'Log'],
  ];
  const TITLES = Object.fromEntries(NAV.map(([id, label]) => [id, label]));

  const route = () => {
    const hash = (location.hash || '#/overview').replace(/^#\/?/, '');
    return NAV.some(([id]) => id === hash) ? hash : 'overview';
  };

  // ---------- shared pieces ----------

  const ripple = (rippleState) => `<div class="ripple" data-state="${rippleState}" aria-hidden="true"><i></i><i></i><i></i></div>`;

  const switchButton = (on, disabled = false, action = 'toggle-background') =>
    `<button class="switch" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="Background mode" data-action="${action}" ${disabled ? 'disabled' : ''}></button>`;

  function logLines(lines) {
    if (!lines.length) return '<p class="log-empty">Nothing has happened yet.</p>';
    return lines
      .map((line) => {
        const at = line.indexOf('  ');
        const time = at > 0 ? line.slice(0, at) : '';
        const text = at > 0 ? line.slice(at + 2) : line;
        const tone = /failed|refused|cancelled|could not|skipped|bot check|switched off/i.test(text) ? 'warn' : /read, then|arrived through|started|saved/i.test(text) ? 'good' : '';
        return `<div><span class="t">${esc(time)}</span>  <span class="${tone}">${esc(text)}</span></div>`;
      })
      .join('');
  }

  const personaName = (id) => ((state.personas || []).find((p) => p.id === id) || {}).name || id;
  const personaStats = (id) => (state.stats.personas || []).find((p) => p.personaId === id);

  function headline() {
    const s = state.scheduler;
    const bg = state.settings.background;
    if (s.state === 'running') {
      return {
        state: s.stopping ? 'stopping' : 'running',
        title: `Reading as ${esc(personaName(s.running.personaId))}…`,
        text: s.stopping ? 'The computer is in use, so the session is being wound down.' : 'Started ' + clock(s.running.startedAt) + '. It winds down the moment the keyboard or mouse is used.',
      };
    }
    if (!bg.enabled) {
      return {
        state: 'off',
        title: 'Background mode is off.',
        text: 'Nothing browses on its own. Turn it on and Emanate reads as its personas while you are away from the computer.',
      };
    }
    if (!state.personas.some((p) => p.enabled)) {
      return { state: 'off', title: 'No persona is switched on.', text: 'Background mode is on, but there is nobody to read as. Switch a persona on first.' };
    }
    if (s.state === 'scheduled') {
      return {
        state: 'scheduled',
        title: `Next session at ${clock(s.scheduledFor)}.`,
        text: `The computer has been quiet, so a session is arranged. It is dropped if you come back before then.`,
      };
    }
    if (bg.activeHours && !inHours(bg.activeHours)) {
      return { state: 'waiting', title: 'Outside the active hours.', text: `Sessions run between ${bg.activeHours.start}:00 and ${bg.activeHours.end}:00.` };
    }
    if (int(s.sessionsToday) >= bg.dailySessionBudget) {
      return { state: 'waiting', title: "Today's sessions are done.", text: `The daily budget of ${plural(bg.dailySessionBudget, 'session')} is reached. More tomorrow.` };
    }
    return {
      state: 'waiting',
      title: 'Waiting until you step away.',
      text: `After ${plural(bg.idleMinutes, 'quiet minute')}, one session is arranged ${bg.minDelayMinutes}–${bg.maxDelayMinutes} minutes later. Today: ${plural(s.sessionsToday, 'session')} of ${bg.dailySessionBudget}.`,
    };
  }

  function inHours(span) {
    const hour = new Date().getHours();
    return span.start <= span.end ? hour >= span.start && hour < span.end : hour >= span.start || hour < span.end;
  }

  // ---------- views ----------

  function overview() {
    const h = headline();
    const s = state.scheduler;
    const on = state.settings.background.enabled;
    const today = state.stats.days[state.stats.days.length - 1] || {};
    const running = s.state === 'running';
    const actions = running
      ? `<button class="btn" data-action="stop">Stop this session</button>`
      : `<button class="btn ${on ? '' : 'btn-primary'}" data-action="run">Run one session now</button>
         <button class="btn ${on ? '' : 'btn-primary'}" data-action="toggle-background">${on ? 'Turn background mode off' : 'Turn background mode on'}</button>
         <a class="btn btn-quiet" href="#/personas">Choose personas</a>`;
    return `<div class="page">
      <div class="hero">
        ${ripple(h.state)}
        <div>
          <h2>${h.title}</h2>
          <p>${esc(h.text)}</p>
          <div class="actions">${actions}</div>
        </div>
      </div>

      <div class="tiles">
        ${tile('Sessions today', int(today.sessions), `of ${state.settings.background.dailySessionBudget}`, '')}
        ${tile('Pages read today', int(today.pages), '', '')}
        ${tile('Arrived through a search', int(today.viaSearch), 'today', '')}
        ${tile('Advertising services seen', int(today.services), 'today', '')}
        ${tile('Streak', int(state.stats.totals.streak), state.stats.totals.streak === 1 ? 'day' : 'days', '')}
      </div>

      <div class="section">
        <h2>How it works</h2>
        <div class="steps">
          <div class="step"><span class="n">1</span><h3>Personas read as themselves</h3><p>Each persona has its own browser profile and its own ordinary interests: bread, bikes, houseplants. Emanate opens the Chrome or Edge already on this computer and reads a handful of public sites.</p></div>
          <div class="step"><span class="n">2</span><h3>The advertising industry notices</h3><p>Those sites carry the usual advertising and analytics. Each visit is counted, so the profile attached to this connection slowly fills with interests that are not yours.</p></div>
          <div class="step"><span class="n">3</span><h3>You stay in charge</h3><p>Nothing runs until you turn background mode on, and it stops the moment you come back. Everything stays on this computer.</p></div>
        </div>
      </div>

      <div class="section">
        <h2>Recent activity</h2>
        <div class="log">${logLines(state.log.slice(-14))}</div>
        <p class="small muted mt8"><a href="#/log" class="btn btn-quiet btn-sm">Full log</a></p>
      </div>
    </div>`;
  }

  function tile(label, value, small, sub) {
    return `<div class="tile"><div class="label">${esc(label)}</div><div class="value num">${esc(value)}${small ? `<small>${esc(small)}</small>` : ''}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>`;
  }

  function personas() {
    const all = state.personas;
    const shown = all.filter((p) => p.pack === ui.pack);
    const on = all.filter((p) => p.enabled).length;
    const packs = [
      ['everyday', 'Everyday'],
      ['high-value', 'High-value'],
    ];
    return `<div class="page">
      <p class="lead">Each persona is a fictional reader with its own browser profile. A persona that is on takes part in sessions; about a third of its arrivals go through a real search first.</p>
      <div class="toolbar">
        <div class="seg" role="tablist">${packs.map(([id, label]) => `<button role="tab" aria-selected="${ui.pack === id}" class="${ui.pack === id ? 'active' : ''}" data-action="pack" data-pack="${id}">${label} · ${all.filter((p) => p.pack === id).length}</button>`).join('')}</div>
        <span class="spacer"></span>
        <span class="small muted">${on} of ${all.length} on</span>
        <button class="btn btn-sm" data-action="pack-${ui.pack}-on">Switch all ${ui.pack === 'everyday' ? 'everyday' : 'high-value'} on</button>
        <button class="btn btn-sm" data-action="pack-${ui.pack}-off">all off</button>
      </div>
      ${forgeCard()}
      ${freshCard()}
      <div class="personas">
        ${shown.map(personaCard).join('')}
      </div>
    </div>`;
  }

  // Fresh searches for the personas there already are (see fresh.js in the
  // engine): a stock of new searches for every persona that is on, each typed
  // once and then replaced. The model writes words only, and each one is
  // checked before it is kept and shown on the persona's card.
  function freshCard() {
    const ai = state.settings.ai;
    const ready = Boolean(ai.baseUrl && ai.model);
    const running = Boolean(state.freshRunning);
    const last = state.freshResult;
    const waiting = Object.values(state.fresh || {}).filter((row) => row.fresh.length).length;
    const lines = [];
    if (last) {
      const wrote = last.written.filter((w) => w.added > 0);
      if (wrote.length) lines.push(`Wrote ${wrote.reduce((n, w) => n + w.added, 0)} for ${wrote.map((w) => w.name).join(', ')}.`);
      const none = last.written.filter((w) => !w.added);
      if (none.length) lines.push(`Nothing new for ${none.map((w) => w.name).join(', ')}: the model repeated what was there.`);
      if (last.full.length) lines.push(`Already stocked: ${last.full.map((w) => w.name).join(', ')}.`);
      for (const f of last.failed) lines.push(`${f.name}: not written, ${f.reason}.`);
      if (last.stoppedEarly) lines.push('Stopped early.');
    }
    return `<div class="card forge">
      <div>
        <h3>Write fresh searches</h3>
        <p class="small muted">Each persona has a few searches of its own, and would type the same ones for weeks. The model writes a stock of new ones${waiting ? ` (${waiting} persona${waiting === 1 ? ' has' : 's have'} some waiting)` : ''}; each is typed once and then replaced, and they are listed on the persona's card.</p>
        ${ready ? '' : '<p class="small">No AI server is set up yet. <a class="btn btn-quiet btn-sm" href="#/settings">Set one up in Settings</a></p>'}
        ${lines.length ? `<p class="small forge-result">${lines.map(esc).join('<br>')}</p>` : ''}
      </div>
      <form class="forge-form fresh-form">
        <button class="btn" type="submit" ${ready && !running ? '' : 'disabled'}>Write fresh searches</button>
        <label class="small">for every persona that is on</label>
      </form>
      ${running ? '<p class="small muted">One persona at a time; each step is in the log. <button class="btn btn-sm btn-quiet" data-action="stop">Stop</button></p>' : ''}
    </div>`;
  }

  // Making personas with the user's own model. The model writes only who the
  // person is and what they search for; real search engines find the sites,
  // and each one is opened and checked before it is kept.
  function forgeCard() {
    const ai = state.settings.ai;
    const ready = Boolean(ai.baseUrl && ai.model);
    const running = state.forgeRunning;
    const usable = ready && !running;
    const last = state.forge;
    const lines = [];
    if (last) {
      if (last.created.length) lines.push(`Made ${last.created.map((c) => c.name).join(', ')}: every site was opened once and kept only if it could be read. ${last.created.length === 1 ? 'It is' : 'They are'} switched off until you turn ${last.created.length === 1 ? 'it' : 'them'} on.`);
      for (const c of last.created) if (c.offBrief) lines.push(`${c.name} is not about the brief: remove it if that is not what you wanted.`);
      for (const s of last.skipped) lines.push(`${s.name}: not made, ${s.reason}.`);
      for (const d of last.dropped) if (d.reason) lines.push(d.name ? `${d.name}: not used, ${d.reason}.` : `Nothing was written: ${d.reason}.`);
      if (last.stoppedEarly) lines.push('Stopped early.');
    }
    return `<div class="card forge">
      <div>
        <h3>Make a persona with your AI</h3>
        <p class="small muted">The model writes who the person is and what they search for. Search engines then find the sites, and Emanate opens each one and keeps only what can be read. Nothing intimate gets through, and a new persona starts switched off.</p>
        ${ready ? '' : '<p class="small">No AI server is set up yet. <a class="btn btn-quiet btn-sm" href="#/settings">Set one up in Settings</a></p>'}
        ${lines.length ? `<p class="small forge-result">${lines.map(esc).join('<br>')}</p>` : ''}
      </div>
      <form class="forge-form">
        <input type="text" name="brief" maxlength="300" placeholder="What are they into? Leave it empty and the model chooses" aria-label="What the new persona is into" ${usable ? '' : 'disabled'}>
        <label class="small">Make <select name="count" aria-label="How many personas to make" ${usable ? '' : 'disabled'}>${[1, 2, 3].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></label>
        <label class="small">for the <select name="pack" aria-label="Which pack" ${usable ? '' : 'disabled'}><option value="everyday">everyday pack</option><option value="high-value">high-value pack</option></select></label>
        <button class="btn btn-primary" type="submit" ${usable ? '' : 'disabled'}>Write persona</button>
      </form>
      ${running ? '<p class="small muted">This takes a few minutes; each step is in the log. <button class="btn btn-sm btn-quiet" data-action="stop">Stop</button></p>' : ''}
    </div>`;
  }

  function personaCard(p) {
    const stats = personaStats(p.id) || {};
    const off = p.urls.filter((u) => u.disabled).length;
    const open = ui.expanded.has(p.id);
    const siteRow = (u) => {
      const { host, path } = hostOf(u.url);
      const state_ = u.disabled
        ? `<span class="state bad" title="${esc(u.reason || '')}">${esc(short(u.reason || 'switched off', 44))}</span>`
        : `<span class="state ${u.strikes ? 'warn' : ''}">${plural(u.visits, 'visit')}${u.strikes ? ` · ${u.strikes} of 3 strikes` : ''}</span>`;
      const acts = u.disabled
        ? `${u.added ? '' : `<button class="btn btn-sm btn-quiet" data-action="site-reenable" data-id="${p.id}" data-url="${esc(u.url)}">Put back</button>`}<button class="btn btn-sm btn-quiet btn-danger" data-action="site-forget" data-id="${p.id}" data-url="${esc(u.url)}">Remove</button>`
        : `<button class="btn btn-sm btn-quiet btn-danger" data-action="site-forget" data-id="${p.id}" data-url="${esc(u.url)}" title="Take this site away for good">Remove</button>`;
      return `<li class="site"><span class="host" title="${esc(u.url)}">${esc(host)}<span class="path">${esc(short(path, 46))}</span></span>${state_}<span class="acts">${acts}</span></li>`;
    };
    const made = p.custom
      ? `<p class="small muted made-note">Made with AI${p.made && p.made.at ? ` on ${new Date(p.made.at).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })}` : ''}${p.made && p.made.brief ? `, from "${esc(short(p.made.brief, 80))}"` : ''}${p.made && p.made.offBrief ? ', though the model wrote about something else' : ''}. <button class="btn btn-sm btn-quiet ${ui.removeArmed === p.id ? 'btn-danger' : ''}" data-action="persona-remove" data-id="${p.id}">${ui.removeArmed === p.id ? 'Click again to remove it and its browser profile' : 'Remove persona'}</button></p>`
      : '';
    const fresh = (state.fresh || {})[p.id];
    return `<article class="persona ${p.enabled ? 'on' : ''}">
      <div class="persona-head">
        <div class="text">
          <h3>${esc(p.name)} ${p.pack === 'high-value' ? '<span class="tag ember">high-value</span>' : ''}${p.sensitive ? '<span class="tag warn">sensitive</span>' : ''}${p.custom ? '<span class="tag sage">made with AI</span>' : ''}</h3>
          <p class="blurb">${esc(p.blurb)}</p>
        </div>
        <button class="switch" role="switch" aria-checked="${p.enabled}" aria-label="${esc(p.name)}" data-action="persona" data-id="${p.id}"></button>
      </div>
      <div class="persona-meta">
        <span><b>${p.urls.length}</b> sites${off ? `, <b>${off}</b> switched off` : ''}</span>
        <span><b>${int(stats.sessions)}</b> sessions</span>
        <span><b>${int(stats.pages)}</b> pages</span>
        <span><b>${p.searches.length}</b> searches</span>
        ${fresh && fresh.fresh.length ? `<span><b>${fresh.fresh.length}</b> fresh in stock</span>` : ''}
      </div>
      <details class="sites" data-id="${p.id}" ${open ? 'open' : ''}>
        <summary>Sites and searches</summary>
        <ol>${p.urls.map(siteRow).join('')}</ol>
        <form class="add-site" data-id="${p.id}"><input type="url" placeholder="Add a public page, starting with https" aria-label="Add a site to ${esc(p.name)}" maxlength="300" required><button class="btn btn-sm" type="submit">Add</button></form>
        <p class="small muted sites-note">Searches: ${p.searches.map((q) => `<span class="tag">${esc(q)}</span>`).join(' ')}</p>
        ${fresh ? `<p class="small muted sites-note">Fresh searches, typed once each: ${fresh.fresh.map((q) => `<span class="tag sage">${esc(q)}</span>`).join(' ')}${fresh.used ? `<span class="small"> ${fresh.used} used earlier</span>` : ''}${fresh.fresh.length ? ` <button class="btn btn-sm btn-quiet" data-action="fresh-clear" data-id="${p.id}">Clear</button>` : ''}</p>` : ''}
        ${made}
      </details>
    </article>`;
  }

  function stats() {
    const t = state.stats.totals;
    const days = state.stats.days;
    const maxPages = Math.max(1, ...days.map((d) => int(d.pages)));
    const columns = days
      .map((d) => {
        const total = int(d.pages);
        const via = Math.min(total, int(d.viaSearch));
        const title = `${dayLabel(d.day)}: ${plural(d.sessions, 'session')}, ${plural(d.pages, 'page')}, ${plural(d.viaSearch, 'search arrival')}, ${plural(d.services, 'advertising service')}`;
        return `<div class="col" title="${esc(title)}">
          <div class="stack" data-height="${Math.max(total ? 3 : 0, Math.round((total / maxPages) * 112))}px">
            ${total ? `<i class="pages" data-height="${Math.round(((total - via) / Math.max(total, 1)) * 100)}%"></i><i class="search" data-height="${Math.round((via / Math.max(total, 1)) * 100)}%"></i>` : ''}
          </div>
          <span class="day ${d.day === state.stats.today ? 'today' : ''}">${d.day.slice(8)}</span>
        </div>`;
      })
      .join('');
    const categories = { advertising: 'advertising', retargeting: 'retargeting', analytics: 'analytics', 'data-broker': 'data broker', verification: 'verification', affiliate: 'affiliate' };
    return `<div class="page">
      <p class="lead">What the personas have read, and which advertising services were there to see it. A service counts only when it actually answered.</p>
      <div class="tiles">
        ${tile('Sessions', int(t.sessions), '', '')}
        ${tile('Pages read', int(t.pages), '', '')}
        ${tile('Through a search', int(t.viaSearch), 'arrivals', '')}
        ${tile('Advertising services', int(t.services), `from ${int(t.companies)} companies`, '')}
        ${tile('Streak', int(t.streak), 'days', '')}
      </div>
      ${int(t.trackersBlocked) > 0 ? `<p class="small muted">Service connections: <b>${int(t.trackersConnected)}</b> answered, <b>${int(t.trackersBlocked)}</b> blocked by your network or DNS filter (only answered connections count above).</p>` : ''}

      <div class="section">
        <h2>Pages read, last ${days.length} days</h2>
        <div class="card">
          <div class="chart">${columns}</div>
          <div class="legend"><span><i class="swatch pages"></i>pages read directly</span><span><i class="swatch search"></i>pages arrived at through a search</span></div>
        </div>
      </div>

      <div class="section">
        <h2>Personas</h2>
        <div class="card flush">
          ${state.stats.personas.length ? `<table class="table"><thead><tr><th>Persona</th><th class="r">Sessions</th><th class="r">Pages</th><th class="r">Through a search</th><th class="r">Skipped</th></tr></thead><tbody>
            ${state.stats.personas.map((p) => `<tr><td>${esc(p.name)}</td><td class="r">${int(p.sessions)}</td><td class="r">${int(p.pages)}</td><td class="r">${int(p.viaSearch)}</td><td class="r">${int(p.skipped)}</td></tr>`).join('')}
          </tbody></table>` : '<p class="small muted pad10">No sessions yet.</p>'}
        </div>
      </div>

      <div class="section">
        <h2>Advertising services most often seen</h2>
        <div class="card flush">
          ${state.stats.topTrackers.length ? `<table class="table"><thead><tr><th>Service</th><th>Company</th><th>Kind</th><th class="r">Pages</th></tr></thead><tbody>
            ${state.stats.topTrackers.map((s) => `<tr><td class="key wrap">${esc(s.key)}</td><td>${esc(s.company)}</td><td><span class="tag">${esc(categories[s.category] || s.category)}</span></td><td class="r">${int(s.visits)}</td></tr>`).join('')}
          </tbody></table>` : '<p class="small muted pad10">Nothing yet. Services show up here as soon as a persona has read a page that carries them.</p>'}
        </div>
      </div>
    </div>`;
  }

  function effect() {
    const e = state.effect;
    const running = Boolean(state.effectRunning);
    const probeOn = Boolean(state.settings && state.settings.probe && state.settings.probe.enabled);
    const usingSystem = !state.settings || !state.settings.browser || state.settings.browser.resolver === 'system';
    const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);
    const verdictLabel = { evidence: 'Evidence it works', none: 'No effect seen', unknown: 'Too early to say' };
    const rows = (e && e.perPersona) || [];
    const totalAds = rows.reduce((n, r) => n + int(r.nTreatment) + int(r.nControl), 0);
    const maxDays = rows.reduce((n, r) => Math.max(n, int(r.days)), 0);
    const table = !rows.length
      ? '<p class="small muted pad10">The effect check has not run yet. Turn on a persona and run it once, or switch on automatic checks below.</p>'
      : `<table class="table effect"><thead><tr><th>Persona</th><th class="verdict">Verdict</th><th class="r">Persona profile</th><th class="r">Clean profile</th><th class="r">Runs ahead</th><th class="r">Own sites</th><th class="r">p-value</th></tr></thead><tbody>
          ${rows
            .map(
              (r) => `<tr>
                <td>${esc(r.name)}</td>
                <td class="verdict"><span class="tag${r.verdict === 'evidence' ? ' sage' : ''}">${esc(verdictLabel[r.verdict] || r.verdict)}</span><div class="small muted">${esc(r.text || '')}</div></td>
                <td class="r">${int(r.hitsTreatment)}/${int(r.nTreatment)} (${pct(r.shareTreatment)})</td>
                <td class="r">${int(r.hitsControl)}/${int(r.nControl)} (${pct(r.shareControl)})</td>
                <td class="r">${int(r.compared) ? `${int(r.ahead)} of ${int(r.compared)}` : '—'}</td>
                <td class="r">${r.ownTreatment === null || r.ownTreatment === undefined ? '—' : `${int(r.ownTreatment)} of ${int(r.hitsTreatment)}`}</td>
                <td class="r">${r.p === null || r.p === undefined ? '—' : r.p < 0.001 ? '&lt;0.001' : r.p.toFixed(3)}</td>
              </tr>`,
            )
            .join('')}
        </tbody></table>`;
    return `<div class="page">
      <p class="lead">Does any of this change what advertisers think? The check reads the same ad-carrying pages in each persona's profile and in a separate clean profile, then compares how many adverts match that persona's interests. No advert is ever clicked.</p>
      <div class="card">
        <div class="row">
          <div>
            <div class="label">Automatic effect check</div>
            <div class="small muted">Runs at most twice a day while background mode is on and the computer is idle, whatever the active hours, and never within six hours of the last run.</div>
          </div>
          <label class="switch"><input type="checkbox" data-setting="probe.enabled" ${probeOn ? 'checked' : ''}><span></span></label>
        </div>
      </div>
      <div class="tiles">
        ${tile('Runs', int(e && e.runs), '', '')}
        ${tile('Days', maxDays, 'needs 3+ days', '')}
        ${tile('Adverts read', totalAds, 'across both sides', '')}
        ${tile('Last run', e && e.at ? new Date(e.at).toLocaleDateString() : '—', e && e.stoppedEarly ? 'stopped early' : '', '')}
      </div>
      ${e && e.network && int(e.network.answered) + int(e.network.blocked) > 0 ? `<p class="small muted">Advertising and tracking requests on these pages: <b>${int(e.network.answered)}</b> answered, <b>${int(e.network.blocked)}</b> blocked before they arrived.</p>` : ''}
      ${e && e.network && e.network.note ? `<div class="section"><div class="card"><p class="callout">${esc(e.network.note)}</p>${usingSystem ? '<p class="small muted">Quad9 is suggested: it blocks known malicious sites, and does not block advertising.</p><button class="btn" data-action="resolver-on">Let advertising reach the personas</button>' : ''}</div></div>` : ''}
      <div class="section">
        <div class="row">
          <h2>Results by persona</h2>
          <div>${running ? '<button class="btn" data-action="stop">Stop check</button>' : '<button class="btn" data-action="effect-run">Run the check now</button>'}</div>
        </div>
        <div class="card flush">${table}</div>
        <p class="small muted">On-topic ads: the first count is about the persona's interest, the second is every ad read. Each run of the check is one comparison of the two profiles, and a verdict needs at least 20 ads on each side and at least 3 days of runs. Because every persona is checked at once, a persona counts as evidence only when its record is more than chance would allow for the whole set; before that it says "Too early to say". "Own sites" counts the on-topic ads put there by sites the persona has read, which follow a visitor around; the rest come from other advertisers, and are the plainer sign that the interest has been taken up.</p>
      </div>
    </div>`;
  }

  function price() {
    const p = state.price;
    const running = Boolean(state.priceRunning);
    const fmt = (amount, currency) => (amount === null || amount === undefined ? '—' : `${currency || 'USD'} ${Number(amount).toFixed(2)}`);
    const rows = (p && p.comparisons) || [];
    const table = !rows.length
      ? '<p class="small muted pad10">No price scan has run yet. Click "Scan now" to compare prices between a fresh temporary profile and your active personas.</p>'
      : `<table class="table"><thead><tr><th>Product</th><th>Persona</th><th class="r">Fresh profile</th><th class="r">Persona profile</th><th class="r">Difference</th></tr></thead><tbody>
          ${rows
            .map((r) => {
              const diffText =
                r.diff === null || r.diff === undefined
                  ? esc(r.personaReason || r.freshReason || '—')
                  : r.diff === 0
                    ? 'Same'
                    : `${r.diff > 0 ? '+' : ''}${r.diff.toFixed(2)} (${r.pctDiff > 0 ? '+' : ''}${r.pctDiff}%)`;
              return `<tr>
                <td>${esc(r.label)}</td>
                <td>${esc(r.personaName)}</td>
                <td class="r">${esc(fmt(r.freshPrice, r.currency))}</td>
                <td class="r">${esc(fmt(r.personaPrice, r.currency))}</td>
                <td class="r">${diffText}</td>
              </tr>`;
            })
            .join('')}
        </tbody></table>`;
    return `<div class="page">
      <p class="lead">Do persona profiles see different prices? Each scan opens the same product pages in a brand-new temporary profile (deleted right after) and in your active persona profiles, and compares the machine-readable prices.</p>
      <div class="tiles">
        ${tile('Compared', int(p && p.summary && p.summary.compared), '', '')}
        ${tile('Differences', int(p && p.summary && p.summary.differences), '', '')}
        ${tile('Missing', int(p && p.summary && p.summary.missing), 'no price read', '')}
        ${tile('Last scan', p && p.at ? new Date(p.at).toLocaleDateString() : '—', '', '')}
      </div>
      <div class="section">
        <div class="row">
          <h2>Latest scan</h2>
          <div><button class="btn" data-action="price-run" ${running ? 'disabled' : ''}>${running ? 'Scanning...' : 'Scan now'}</button></div>
        </div>
        <div class="card flush">${table}</div>
      </div>
    </div>`;
  }

  const RANGES = {
    'background.idleMinutes': [1, 60, 'minutes', 'How long the keyboard and mouse must be quiet before a session is arranged.'],
    'background.minDelayMinutes': [1, 180, 'minutes', 'The shortest wait before that session starts.'],
    'background.maxDelayMinutes': [1, 480, 'minutes', 'The longest wait before that session starts.'],
    'background.dailySessionBudget': [1, 500, 'sessions', 'No more than this many sessions a day.'],
    'background.perHostDailyCap': [1, 50, 'visits', 'No site is landed on more often than this a day.'],
    'search.arrivalFraction': null,
    'session.minLandings': [1, 20, 'sites', 'Fewest sites read in one session.'],
    'session.maxLandings': [1, 20, 'sites', 'Most sites read in one session.'],
    'session.minDwellSeconds': [1, 120, 'seconds', 'Shortest time spent on a page.'],
    'session.maxDwellSeconds': [1, 180, 'seconds', 'Longest time spent on a page.'],
    'session.minGapSeconds': [0, 300, 'seconds', 'Shortest pause between sites.'],
    'session.maxGapSeconds': [0, 600, 'seconds', 'Longest pause between sites.'],
    'session.maxHops': [0, 5, 'links', 'Most same-site links followed from a page.'],
  };
  const get = (dotted) => dotted.split('.').reduce((node, key) => (node ? node[key] : undefined), state.settings);

  function numberField(dotted, label) {
    const [min, max, unit, hint] = RANGES[dotted];
    return `<label class="field"><span>${esc(label)}</span><span class="pair"><input type="number" data-setting="${dotted}" value="${int(get(dotted))}" min="${min}" max="${max}" step="1"><small>${esc(unit)}</small></span>${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
  }

  // How the persona browsers look names up. Written into their own profiles,
  // so it is the one place advertising can be let through without touching
  // anything else on the machine or the network.
  const RESOLVER_WORDS = {
    quad9: { label: 'Let advertising reach the personas, via Quad9', note: 'Quad9 blocks known malicious sites, and does not block advertising.' },
    cloudflare: { label: 'Let advertising reach the personas, via Cloudflare', note: "Cloudflare's resolver blocks nothing, malicious or not." },
    google: { label: 'Let advertising reach the personas, via Google', note: "Google's resolver blocks nothing, malicious or not." },
  };

  function resolverField() {
    const chosen = state.settings.browser.resolver;
    const options = [['system', "Use this network's DNS (advertising stays blocked for the personas too)"], ...Object.entries(RESOLVER_WORDS).map(([id, r]) => [id, r.label])];
    const note = chosen === 'system'
      ? "If your network blocks advertising at the DNS level, the personas never see any, so they have nothing to confuse. A public resolver lets advertising reach the persona browsers only. Your own browser keeps using this network's DNS, and nothing on the network changes."
      : (RESOLVER_WORDS[chosen] ? RESOLVER_WORDS[chosen].note + ' ' : '') + "Advertising and tracking now reach the persona browsers only: sessions, the effect check and the price check alike. Your own browser is untouched. Turn it off any time; it applies from the next browser that starts."
    return '<label class="field"><span>Advertising and your DNS filter</span><select data-setting="browser.resolver">' +
      options.map(([v, label]) => '<option value="' + v + '"' + (chosen === v ? ' selected' : '') + '>' + esc(label) + '</option>').join('') +
      '</select><small>' + esc(note) + '</small></label>';
  }

  // The user's own language model, for writing personas. Nothing is sent to
  // it until the address and a model are given here. The server is asked what
  // it has in memory; names it would have to load are shown apart, because
  // loading one is the user's decision to make, not a button's.
  function aiFields() {
    const ai = state.settings.ai;
    const models = (ui.aiModels || []).filter((m) => !/embed|rerank|\btts\b|whisper|audio/i.test(m.id)); // not models you can talk to
    const others = ui.aiOthers || [];
    const chip = (m) => `<button class="tag pick ${m.id === ai.model ? 'chosen' : ''}" data-action="ai-pick" data-model="${esc(m.id)}" title="${esc(m.id)}">${esc(m.name || m.id)}</button>`;
    const rest = (list, shown) => (list.length > shown ? `<span class="small muted">and ${list.length - shown} more</span>` : '');
    const offered = ui.aiModels && ui.aiModels.length
      ? `<div class="field"><span>Models on the server</span><span class="models">${models.slice(0, 24).map(chip).join('')}${rest(models, 24)}</span>${others.length ? `<span class="models"><span class="small muted">Loads only when asked for:</span>${others.slice(0, 12).map(chip).join('')}${rest(others, 12)}</span>` : ''}<small>Click one to use it. The first row is in memory and answers at once; the second loads when first asked, which can take a minute or be refused while the server is busy.</small></div>`
      : '';
    return `<label class="field"><span>Server address</span><span class="pair"><input type="text" class="wide" data-setting="ai.baseUrl" value="${esc(ai.baseUrl)}" placeholder="the computer and port it is on, for example 192.168.1.20:11434" maxlength="300" autocomplete="off" spellcheck="false" aria-label="AI server address"></span><small>Any server on your network that answers the way OpenAI's chat API does: an Ollama router, Ollama itself, LM Studio, llama.cpp, vLLM, Open WebUI. Give the computer and port, with "/v1" on the end if that is how the server is named. Nothing leaves your network, and while this is empty Emanate never talks to any model.</small></label>
      <label class="field"><span>Model</span><span class="pair"><input type="text" class="wide" data-setting="ai.model" value="${esc(ai.model)}" placeholder="press Check to see what the server has ready" maxlength="200" autocomplete="off" spellcheck="false" aria-label="Model"><button class="btn" data-action="ai-check">Check the server</button></span><small>${esc(ui.aiNote || 'A mid-sized model writes the best personas; the very smallest tend to copy the example they are given. Checking asks the server what it has and sends one small question to the model named, if it is already loaded. It never loads anything.')}</small></label>
      <label class="field"><span>API key <span class="muted">(only if the server asks for one)</span></span><span class="pair"><input type="password" class="wide" data-setting="ai.apiKey" value="" placeholder="${ai.hasKey ? 'a key is saved; leave this empty to keep it' : 'most servers on a home network need none'}" maxlength="400" autocomplete="off" aria-label="AI server key">${ai.hasKey ? '<button class="btn btn-sm btn-quiet" data-action="ai-clear-key">Forget it</button>' : ''}</span><small>Kept in settings.json in the data folder, in plain text, and never shown here again.</small></label>
      ${offered}
      <label class="field"><span>Fresh searches</span><span class="check"><input type="checkbox" data-setting="ai.freshSearches" ${ai.freshSearches ? 'checked' : ''}> Write new searches by itself when a persona runs out</span><small>Before a session, a persona with fewer than four fresh searches left is given up to twelve more: one small request to the server, made before the browser opens. If the server does not answer, the session goes ahead with the persona's own searches. Nothing is asked until this is on.</small></label>`;
  }

  function settings() {
    const bg = state.settings.background;
    const hours = bg.activeHours || { start: 9, end: 22 };
    const hourOptions = (selected) => Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === selected ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('');
    return `<div class="page">
      <p class="lead">Changes take effect at once and are saved in the data folder.</p>

      <div class="section flush">
        <h2>Background mode</h2>
        <div class="card form">
          <label class="field"><span>Background mode</span><span class="check"><input type="checkbox" data-setting="background.enabled" ${bg.enabled ? 'checked' : ''}> ${bg.enabled ? 'On: sessions run while you are away' : 'Off: nothing browses on its own'}</span></label>
          ${numberField('background.idleMinutes', 'Quiet time needed')}
          ${numberField('background.minDelayMinutes', 'Shortest wait')}
          ${numberField('background.maxDelayMinutes', 'Longest wait')}
          ${numberField('background.dailySessionBudget', 'Daily budget')}
          ${numberField('background.perHostDailyCap', 'Per-site daily cap')}
          <label class="field"><span>Active hours</span><span class="check"><input type="checkbox" data-setting="background.hours" ${bg.activeHours ? 'checked' : ''}> Only between</span>
            <span class="pair">
              <select data-setting="background.activeHours.start" ${bg.activeHours ? '' : 'disabled'}>${hourOptions(hours.start)}</select>
              <span class="muted">and</span>
              <select data-setting="background.activeHours.end" ${bg.activeHours ? '' : 'disabled'}>${hourOptions(hours.end)}</select>
            </span><small>Leave unticked to run at any hour. A span that passes midnight is fine.</small></label>
        </div>
      </div>

      <div class="section">
        <h2>Arriving through a search</h2>
        <div class="card form">
          <label class="field"><span>Search arrivals</span><span class="check"><input type="checkbox" data-setting="search.enabled" ${state.settings.search.enabled ? 'checked' : ''}> Sometimes arrive by running a real search and clicking a result</span><small>The site then sees a referrer that genuinely happened. Only ordinary results are ever clicked, never an advertisement, and a bot check is left alone.</small></label>
          <label class="field"><span>Share of arrivals</span><span class="pair"><input type="number" data-setting="search.arrivalFraction" value="${Math.round(state.settings.search.arrivalFraction * 100)}" min="0" max="100" step="5"><small>%</small></span></label>
        </div>
      </div>

      <div class="section">
        <h2>Reading</h2>
        <div class="card form">
          ${numberField('session.minLandings', 'Fewest sites a session')}
          ${numberField('session.maxLandings', 'Most sites a session')}
          ${numberField('session.minDwellSeconds', 'Shortest time on a page')}
          ${numberField('session.maxDwellSeconds', 'Longest time on a page')}
          ${numberField('session.minGapSeconds', 'Shortest pause between sites')}
          ${numberField('session.maxGapSeconds', 'Longest pause between sites')}
          ${numberField('session.maxHops', 'Most links followed')}
        </div>
      </div>

      <div class="section">
        <h2>Browser</h2>
        <div class="card form">
          <label class="field"><span>Browser</span><select data-setting="browser.channel">
            ${[['auto', `Automatic (${state.browser ? state.browser.channel : 'none found'})`], ['chrome', 'Google Chrome'], ['msedge', 'Microsoft Edge']].map(([v, label]) => `<option value="${v}" ${state.settings.browser.channel === v ? 'selected' : ''}>${esc(label)}</option>`).join('')}
          </select><small>The browser already installed, started as the Start menu starts it. Nothing about it is disguised.</small></label>
          <label class="field"><span>Window</span><select data-setting="browser.windowMode">
            ${[['normal', 'A normal window'], ['minimized', 'Minimized']].map(([v, label]) => `<option value="${v}" ${state.settings.browser.windowMode === v ? 'selected' : ''}>${esc(label)}</option>`).join('')}
          </select><small>Minimized keeps the window out of the way. Either way it closes itself when the session ends.</small></label>
          ${resolverField()}
        </div>
      </div>

      <div class="section">
        <h2>AI server <span class="tag sage">optional</span></h2>
        <div class="card form stack">
          ${aiFields()}
        </div>
      </div>

      <div class="section">
        <h2>Data</h2>
        <div class="card form">
          <label class="field"><span>Everything is kept here</span><span class="pair"><input type="text" value="${esc(state.dataDir)}" readonly aria-label="Data folder" class="wide"><button class="btn" data-action="open-folder">Open folder</button></span><small>Settings, the activity log and one browser profile per persona. Deleting this folder deletes everything Emanate knows.</small></label>
          <div class="field"><span>Start over</span><span class="pair"><button class="btn ${ui.armed ? 'btn-danger' : ''}" data-action="reset">${ui.armed ? 'Click again to delete every profile and the log' : 'Delete all profiles and history'}</button></span><small>The personas and settings stay; the browser profiles, the activity log and the reports go.</small></div>
        </div>
      </div>
    </div>`;
  }

  function log() {
    return `<div class="page">
      <p class="lead">Everything Emanate has done since it was started, newest last. The same lines are appended to emanate.log in the data folder.</p>
      <div class="log tall">${logLines(state.log)}</div>
    </div>`;
  }

  const VIEWS = { overview, personas, stats, effect, price, settings, log };

  // ---------- rendering ----------

  function renderChrome() {
    const onCount = state.personas.filter((p) => p.enabled).length;
    nav.innerHTML = NAV.map(
      ([id, label]) => `<a class="nav-item ${route() === id ? 'active' : ''}" href="#/${id}" ${route() === id ? 'aria-current="page"' : ''}>${ICONS[id]}<span>${label}</span>${id === 'personas' ? `<span class="count">${onCount}/${state.personas.length}</span>` : ''}</a>`,
    ).join('');
    versionLabel.textContent = state.version;
    const on = state.settings.background.enabled;
    const running = state.scheduler.state === 'running';
    const status = running ? 'Reading now' : !on ? 'Nothing runs on its own' : state.scheduler.state === 'scheduled' ? `Next at ${clock(state.scheduler.scheduledFor)}` : 'Waiting for you to step away';
    switchCard.innerHTML = `<div class="persona-head centered">
        <div class="text"><div class="small strong">Background mode</div><div class="small muted">${esc(status)}</div></div>
        ${switchButton(on)}
      </div>`;
  }

  function render() {
    if (!state) return;
    renderChrome();
    const id = route();
    // Leave a form alone while something in it is being used.
    const active = document.activeElement;
    const busy = main.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'SELECT');
    if (busy && main.dataset.view === id && !main.dataset.force) return;
    delete main.dataset.force;
    main.dataset.view = id;
    main.innerHTML = `<div class="topbar"><h1>${TITLES[id]}</h1><div class="actions">${
      state.scheduler.state === 'running' ? '<button class="btn btn-sm" data-action="stop">Stop session</button>' : state.forgeRunning ? '<button class="btn btn-sm" data-action="stop">Stop writing personas</button>' : id !== 'overview' ? '<button class="btn btn-sm" data-action="run">Run one session now</button>' : ''
    }</div></div>${VIEWS[id]()}`;
    // Sizes that depend on the numbers are applied here, as the content policy allows.
    for (const el of main.querySelectorAll('[data-height]')) el.style.height = el.dataset.height;
    // Keep open persona lists open.
    for (const details of main.querySelectorAll('details.sites')) details.addEventListener('toggle', () => (details.open ? ui.expanded.add(details.dataset.id) : ui.expanded.delete(details.dataset.id)));
  }

  function accept(next) {
    state = next;
    render();
  }

  api.onState(accept);
  api.onLog((line) => {
    if (!state) return;
    state.log.push(line);
    if (state.log.length > 400) state.log.shift();
    if (route() === 'overview' || route() === 'log') render();
  });
  api.state().then(accept);

  window.addEventListener('hashchange', () => {
    ui.armed = false;
    main.dataset.force = '1';
    render();
    main.scrollTop = 0;
  });

  // ---------- acting (from anywhere on the page, the sidebar included) ----------

  document.body.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const id = target.dataset.id;
    try {
      if (action === 'toggle-background') {
        await api.settings({ background: { enabled: !state.settings.background.enabled } });
        toast(state.settings.background.enabled ? 'Background mode is on' : 'Background mode is off');
      } else if (action === 'run') {
        const before = state.log.length;
        const s = await api.run();
        if (s && s.state !== 'running') toast('A session could not be started. See the log.', true);
        else toast('Starting a session…');
        void before;
      } else if (action === 'stop') {
        await api.stop();
        toast(state.freshRunning ? 'It will stop after the persona it is on' : state.forgeRunning ? 'It will stop after the page it is on; whatever was already made stays made' : 'The session will stop after the page it is on');
      } else if (action === 'persona-remove') {
        if (ui.removeArmed !== id) {
          ui.removeArmed = id;
          main.dataset.force = '1';
          render();
          toast('Click the red button again to confirm');
        } else {
          ui.removeArmed = null;
          const name = personaName(id);
          await api.site(id, 'remove-persona');
          toast(`${name} removed, with its browser profile`);
        }
      } else if (action === 'ai-check') {
        const result = await api.checkAi();
        ui.aiModels = result.models || [];
        ui.aiOthers = result.others || [];
        ui.aiNote = result.message;
        // One model ready and none named: that is the one.
        if (result.models && result.models.length === 1 && !state.settings.ai.model) await api.settings({ ai: { model: result.models[0].id } });
        main.dataset.force = '1';
        toast(result.message, !result.ok);
      } else if (action === 'ai-pick') {
        await api.settings({ ai: { model: target.dataset.model } });
        ui.aiNote = `Using ${target.dataset.model}.`;
        toast('Saved');
      } else if (action === 'ai-clear-key') {
        await api.settings({ ai: { clearKey: true } });
        toast('The key was forgotten');
      } else if (action === 'fresh-clear') {
        await api.site(id, 'clear-searches');
        toast(`${personaName(id)}: its fresh searches were taken away`);
      } else if (action === 'persona') {
        const p = state.personas.find((x) => x.id === id);
        await api.persona(id, !p.enabled);
      } else if (action === 'pack') {
        ui.pack = target.dataset.pack;
        main.dataset.force = '1';
        render();
      } else if (action.endsWith('-on') || action.endsWith('-off')) {
        const pack = action.slice(0, action.lastIndexOf('-'));
        for (const p of state.personas.filter((x) => x.pack === pack)) await api.persona(p.id, action.endsWith('-on'));
      } else if (action === 'site-reenable') {
        await api.site(id, 'reenable', target.dataset.url);
      } else if (action === 'site-forget') {
        await api.site(id, 'forget', target.dataset.url);
      } else if (action === 'open-folder') {
        const error = await api.openDataFolder();
        if (error) toast(`The folder could not be opened: ${error}`, true);
      } else if (action === 'reset') {
        if (!ui.armed) {
          ui.armed = true;
          main.dataset.force = '1';
          render();
          toast('Click the red button again to confirm');
        } else {
          await api.resetAll();
        }
      } else if (action === 'resolver-on') {
        // The scoped fix for a DNS filter that blocks advertising: the persona
        // browsers alone, from the next one that starts.
        const result = await api.settings({ browser: { resolver: 'quad9' } });
        if (result.problems && result.problems.length) toast(`Not accepted: ${result.problems.map((p) => p.key).join(', ')}`, true);
        else toast('Advertising will reach the persona browsers from the next one that starts (via Quad9). Your own browser and your network are unchanged.');
      } else if (action === 'effect-run') {
        toast('Running the effect check; this takes a few minutes');
        const result = await api.runEffectProbe();
        if (result && result.note) toast(result.note, Boolean(result.failed));
      } else if (action === 'price-run') {
        toast('Scanning prices; this takes a minute or two');
        const result = await api.runPriceCheck();
        if (result && result.note) toast(result.note, Boolean(result.failed));
      }
      // After any action, take the state as it is now rather than waiting for the next update,
      // so that a second click at once acts on what is really so.
      if (action !== 'pack' && action !== 'reset') accept(await api.state());
    } catch (error) {
      toast(error && error.message ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error), true);
    }
  });

  document.body.addEventListener('submit', async (event) => {
    // The two forms share their looks (forge-form), so each is told apart by the class of its own.
    const fresh = event.target.closest('form.fresh-form');
    if (fresh) {
      event.preventDefault();
      try {
        await api.writeSearches({});
        toast('Writing fresh searches, one persona at a time. Each step is in the log.');
      } catch (error) {
        toast(error && error.message ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error), true);
      }
      accept(await api.state());
      return;
    }
    const forge = event.target.closest('form.forge-form');
    if (forge) {
      event.preventDefault();
      try {
        await api.forge({ brief: forge.elements.brief.value.trim(), count: Number(forge.elements.count) || 1, pack: forge.elements.pack.value });
        toast('Writing personas; this takes a few minutes. Each step is in the log.');
      } catch (error) {
        toast(error && error.message ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error), true);
      }
      accept(await api.state());
      return;
    }
    const form = event.target.closest('form.add-site');
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector('input');
    const url = input.value.trim();
    if (!url) return;
    try {
      await api.site(form.dataset.id, 'add', url);
      input.value = '';
      toast('Site added');
    } catch (error) {
      toast(error && error.message ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error), true);
    }
  });

  // Enter in a settings field means "done", the same as leaving it.
  document.body.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.closest && event.target.closest('input[data-setting]')) event.target.blur();
  });

  document.body.addEventListener('change', async (event) => {
    const input = event.target.closest('[data-setting]');
    if (!input) return;
    const key = input.dataset.setting;
    let patch = {};
    const set = (value) => {
      const parts = key.split('.');
      let node = (patch = {});
      for (const part of parts.slice(0, -1)) node = node[part] = {};
      node[parts[parts.length - 1]] = value;
    };
    if (key === 'background.hours') {
      const pick = (name) => Number((main.querySelector(`select[data-setting="background.activeHours.${name}"]`) || {}).value);
      patch = { background: { activeHours: input.checked ? { start: pick('start'), end: pick('end') } : null } };
    } else if (key === 'search.arrivalFraction') {
      set(Math.max(0, Math.min(100, int(input.value))) / 100);
    } else if (input.type === 'checkbox') {
      set(input.checked);
    } else if (input.type === 'number') {
      set(int(input.value));
    } else {
      set(input.value);
    }
    try {
      const result = await api.settings(patch);
      if (result.problems && result.problems.length) toast(`Not accepted: ${result.problems.map((p) => p.key).join(', ')}`, true);
      else toast('Saved');
    } catch (error) {
      toast(error && error.message ? error.message : String(error), true);
    }
    // The page shows the settings as they now are: a key that was just saved
    // leaves its field at once, and whatever the server would not take reverts.
    // (A field still being used is left alone; see render.)
    accept(await api.state());
  });
})();
