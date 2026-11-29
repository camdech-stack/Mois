'use strict';
/* Mois Sans – PWA sans dépendance. Données locales (localStorage) + compte optionnel pour synchroniser et jouer à plusieurs. */
(function () {
  const D = window.DATA;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEY = 'mois_state_v1', PENDING = 'mois_pending_code';
  const DAY = 864e5;
  const MODES = {
    sucre: { label: 'Sans sucre', emoji: '🍬' },
    malbouffe: { label: 'Sans malbouffe', emoji: '🍔' },
    both: { label: 'Sans sucre ni malbouffe', emoji: '🥦' }
  };
  const TARGET_DAYS = 30;

  /* ---------- Stockage ---------- */
  const defaults = () => ({ v: 1, name: '', mode: null, startDate: null, firstStart: null, diag: null, events: [], reasons: [],
    reward: '', favs: [], celebrated: 0, welcomed: false, helpDismissed: false, updatedAt: 0 });
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };
  function load() {
    try { const s = JSON.parse(store.get(KEY)); if (s && s.v === 1) return Object.assign(defaults(), s); } catch (_) {}
    return defaults();
  }
  let state = load();
  let user = null;   // { id, name, email } quand connecté
  let syncTimer = null, syncStatus = '';
  function save(touch = true) {
    if (touch) state.updatedAt = Date.now();
    store.set(KEY, JSON.stringify(state));
    scheduleSync();
  }

  /* ---------- Calculs ---------- */
  const now = () => Date.now();
  const dayKey = d => { d = new Date(d); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const elapsedMs = () => state.startDate ? Math.max(0, now() - new Date(state.startDate).getTime()) : 0;
  const elapsedDays = () => elapsedMs() / DAY;
  const euro = n => n.toFixed(2).replace('.', ',').replace(/,00$/, '') + ' €';
  const mode = () => state.mode || 'both';

  function weekly() {
    if (!state.diag) return null;
    const m = mode(); let items = 0, spend = 0;
    D.quiz.forEach(q => {
      if (!q.perWeek) return;
      const v = q.perWeek[state.diag.answers[q.id]];
      if (v == null) return;
      if (m === 'both' || q.cat === 'both' || q.cat === (m === 'sucre' ? 'sugar' : 'junk')) { items += v; spend += v * q.price; }
    });
    return { items, spend };
  }
  function savings() {
    const w = weekly(); if (!w) return null;
    const d = elapsedDays();
    return { items: Math.floor(d * w.items / 7), money: d * w.spend / 7 };
  }
  function bestDays() {
    const pts = [state.firstStart, ...state.events.filter(e => e.type === 'slip').map(e => e.t)].filter(Boolean)
      .map(t => new Date(t).getTime()).sort((a, b) => a - b);
    let best = 0;
    pts.forEach((p, i) => { best = Math.max(best, (pts[i + 1] || now()) - p); });
    return Math.max(best, elapsedMs()) / DAY;
  }
  function fmtDur(ms) {
    const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60), mi = m % 60;
    const p2 = n => String(n).padStart(2, '0');
    return (d ? `${d}<small>j</small>` : '') + `${d ? p2(h) : h}<small>h</small>${p2(mi)}<small>m</small>`;
  }
  const fmtDate = (d, withTime) => new Date(d).toLocaleString('fr-FR', withTime ?
    { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'long', year: 'numeric' });
  const toLocalInput = d => { d = new Date(d); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
  const summary = () => { const s = savings(); return { startDate: state.startDate, best: +bestDays().toFixed(2), saved: s ? +s.money.toFixed(2) : 0, items: s ? s.items : 0, mode: state.mode }; };
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];
  const addEvent = (type, extra) => { state.events.push(Object.assign({ t: new Date().toISOString(), type }, extra)); };

  /* ---------- Supabase : comptes, synchronisation, groupes ---------- */
  const CFG = window.MOIS_CONFIG || {};
  const sb = (window.supabase && CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY)
    ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } })
    : null;
  const rpc = async (fn, args) => { const { data, error } = await sb.rpc(fn, args); if (error) throw new Error(frErr(error)); return data; };
  function frErr(e) {
    const m = e.message || '';
    if (/Invalid login credentials/i.test(m)) return 'E-mail ou mot de passe incorrect';
    if (/already registered/i.test(m)) return 'Un compte existe déjà avec cet e-mail';
    if (/Password should be at least/i.test(m)) return 'Mot de passe : 8 caractères minimum';
    if (/rate limit|too many/i.test(m)) return 'Trop de tentatives, réessaie dans quelques minutes.';
    if (/Email not confirmed/i.test(m)) return 'Confirme ton e-mail (lien reçu par mail) avant de te connecter.';
    if (/fetch|network/i.test(m)) return 'Connexion impossible. Es-tu en ligne ?';
    return m || 'Erreur';
  }
  const asUser = u => u ? { id: u.id, email: u.email, name: (u.user_metadata && u.user_metadata.name) || (u.email || '').split('@')[0] } : null;
  function scheduleSync() {
    if (!sb || !user) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(pushState, 1200);
  }
  async function pushState() {
    if (!sb || !user) return;
    const s = summary();
    try {
      await rpc('save_profile', { p_name: state.name || user.name, p_state: state, p_start: s.startDate, p_best: s.best, p_saved: s.saved, p_items: s.items, p_mode: s.mode });
      syncStatus = 'ok';
    } catch (e) { syncStatus = 'offline'; }
    if (route() === 'account') render();
  }
  async function afterLogin(u) {
    user = asUser(u);
    if (!state.name) state.name = user.name;
    let srv = null;
    try { const { data } = await sb.from('profiles').select('state').eq('id', user.id).maybeSingle(); srv = data && data.state; } catch (_) {}
    if (srv && srv.startDate) {
      const useServer = !state.startDate || (srv.updatedAt > state.updatedAt &&
        confirm('Ce compte contient déjà un défi en cours.\n\nOK : utiliser les données du compte.\nAnnuler : garder les données de ce téléphone (elles remplaceront celles du compte).'));
      if (useServer) state = Object.assign(defaults(), srv);
    }
    save();
  }
  async function signOutLocal() { try { if (sb) await sb.auth.signOut(); } catch (_) {} user = null; groups = null; }

  /* ---------- Routage ---------- */
  const route = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'home');
  const routeParams = () => new URLSearchParams(location.hash.split('?')[1] || '');
  const go = r => { location.hash = '#/' + r; };

  const TABS = [
    ['home', 'Accueil', '<path d="M3 11.5 12 4l9 7.5V21h-6v-6H9v6H3z"/>'],
    ['recipes', 'Recettes', '<path d="M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4"/>'],
    ['track', 'Suivi', '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/>'],
    ['group', 'Défi à plusieurs', '<circle cx="9" cy="8" r="3.2"/><circle cx="17" cy="9.5" r="2.5"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M15.5 14.4c3 0 5.5 2 5.5 5.2"/>'],
    ['account', 'Compte', '<circle cx="12" cy="8" r="4"/><path d="M4.5 21c.6-4.2 3.5-6.5 7.5-6.5s6.900 2.300 7.500 6.500"/>']
  ];
  function renderTabs() {
    const r = route();
    $('#tabs').innerHTML = TABS.map(([id, label, svg]) =>
      `<button class="tab ${r === id || (id === 'home' && r === 'benefits') ? 'on' : ''}" data-go="${id}" aria-label="${label}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${svg}</svg>${label.replace('Défi à plusieurs', 'À plusieurs')}</button>`).join('');
  }

  const views = { home, benefits, recipes, track, group, account };
  function render() {
    const v = views[route()] || home;
    const el = $('#view'), top = el.scrollTop;
    el.innerHTML = v();
    renderTabs();
    $('#fab').classList.toggle('hidden', route() === 'account');
    if (el.dataset.route === route()) el.scrollTop = top; else el.scrollTop = 0;
    el.dataset.route = route();
    if (v.after) v.after();
  }

  /* ---------- Éléments d'interface ---------- */
  function ring(pct, icon, done, size) {
    const r = 44, c = 2 * Math.PI * r;
    return `<div class="ring"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="${r}" fill="none" stroke="#e6e6ee" stroke-width="7"/>
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="${done ? '#1fa463' : '#f6b81c'}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}"/></svg>
      <div class="em">${icon}</div>${size === 'lg' ? `<span class="pct">${Math.round(pct)}%</span>` : ''}</div>`;
  }
  const benefitPct = b => Math.min(100, elapsedMs() / 36e5 / b.hours * 100);
  const whenLabel = h => h < 48 ? 'après 1 jour' : h < 24 * 14 * 2 ? `après ${Math.round(h / 24)} jours` : `après ${Math.round(h / 24)} jours`;

  function benefitCard(b) {
    const p = benefitPct(b), done = p >= 100;
    return `<div class="benefit ${done ? 'done' : ''}">${ring(p, b.icon, done, 'lg')}<div class="when">${whenLabel(b.hours)}</div><h3>${esc(b.title)}</h3><p>${esc(b.text)}</p></div>`;
  }

  function counterBlock() {
    return `<div class="card counter-card">
      <span class="spark" style="left:22px;top:20px">✨</span><span class="spark" style="right:26px;top:16px">✨</span>
      <div class="lbl">${state.startDate ? 'Sans ' + (mode() === 'sucre' ? 'sucre' : mode() === 'malbouffe' ? 'malbouffe' : 'sucre ni malbouffe') + ' depuis :' : 'Ton défi n’a pas commencé'}</div>
      <div class="big" data-live="counter">${state.startDate ? fmtDur(elapsedMs()) : '–'}</div>
      ${state.startDate ? `<button class="pill" data-act="editStart">${esc(fmtDate(state.startDate, true))} ✏️</button>` : `<button class="btn yellow" data-act="startNow">Commencer maintenant</button>`}
    </div>`;
  }

  function home() {
    const s = savings();
    const dash = '–';
    const pct = Math.min(100, elapsedDays() / TARGET_DAYS * 100);
    const days = Math.floor(elapsedDays());
    const sorted = D.benefits;
    const firstOpen = sorted.findIndex(b => benefitPct(b) < 100);
    const shown = sorted.slice(Math.max(0, (firstOpen < 0 ? sorted.length : firstOpen) - 1));
    return `
    <div class="hero"><h1>Mon mois sans<br>${state.mode === 'sucre' ? 'sucre' : state.mode === 'malbouffe' ? 'malbouffe' : 'sucre ni malbouffe'}</h1>
      <button class="info" data-act="info" aria-label="À propos">i</button></div>
    <div class="wrap pull-up">
      ${counterBlock()}
      <div class="stats">
        <button class="stat" data-act="${s ? 'statsInfo' : 'diag'}"><div class="top">🚫 <span data-live="items">${s ? s.items : dash}</span></div><div class="sub">${s ? esc(unitName()) + ' évités' : 'éléments évités'}</div><span class="chev">›</span></button>
        <button class="stat" data-act="${s ? 'statsInfo' : 'diag'}"><div class="top">💶 <span data-live="money">${s ? euro(s.money) : dash + ' €'}</span></div><div class="sub">économisés depuis mon départ</div><span class="chev">›</span></button>
      </div>
      ${!state.diag ? `<button class="banner" data-act="diag">📝 <span>Fais ton diagnostic (2 min) pour calculer tes économies</span><span class="go">›</span></button>` : ''}
      <button class="card reward" data-act="reward" style="width:100%;text-align:left">
        <b>🎁 ${state.reward ? 'Ma récompense' : 'Définir ma récompense'}</b>
        ${state.reward ? `<p class="goal">${esc(state.reward)}</p>` : 'Un voyage, un resto, un cadeau, n’importe quel petit plaisir (non alimentaire !) qui te motive, à toi de choisir !'}
      </button>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:baseline"><h3>Défi ${TARGET_DAYS} jours</h3><span class="link">${Math.min(days, TARGET_DAYS)} / ${TARGET_DAYS}</span></div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="small muted">Record : <b>${bestDays() < 1 ? Math.floor(bestDays() * 24) + ' h' : Math.floor(bestDays()) + ' j'}</b> sans écart ${pct >= 100 ? ' · 🏆 Défi réussi !' : ''}</div>
      </div>

      <div class="section-title"><h2>Mes bénéfices santé</h2><a class="link" href="#/benefits">Tout voir</a></div>
      <div class="carousel">${shown.map(benefitCard).join('')}</div>

      <div class="section-title"><h2>Pourquoi je me lance</h2></div>
      <div class="card">
        <div class="row"><div class="ic">🎯</div><div class="tx">Mes raisons de tenir</div></div>
        <div class="chips" style="margin-top:12px">${state.reasons.map((r, i) => `<span class="chip">${esc(r)} <button class="x" data-act="delReason" data-i="${i}" aria-label="Supprimer">✕</button></span>`).join('') || '<span class="muted">Ajoute tes raisons : elles s’afficheront quand l’envie sera forte.</span>'}</div>
        <form class="inline-form" data-form="reason"><input type="text" name="r" maxlength="60" placeholder="Ex : retrouver la forme" autocomplete="off"><button class="btn sm" type="submit">Ajouter</button></form>
        <div class="chips" style="margin-top:10px">${['Plus d’énergie', 'Mieux dormir', 'Perdre du poids', 'Économiser', 'Peau plus nette', 'Montrer l’exemple'].filter(x => !state.reasons.includes(x)).map(x => `<button class="chip ghost" data-act="addReason" data-v="${esc(x)}">+ ${esc(x)}</button>`).join('')}</div>
      </div>

      <div class="section-title"><h2>Ce que je ressens</h2></div>
      <div class="card">
        <div class="row" style="cursor:default"><div class="ic lilac">🙂</div><div class="tx" style="color:#6f78e0">Comment je me sens aujourd’hui ?</div></div>
        <div class="moods">${D.moods.map((m, i) => `<button class="mood ${todayMood() === i ? 'sel' : ''}" data-act="mood" data-i="${i}">${m[0]}<small>${m[1]}</small></button>`).join('')}</div>
        <div class="divider"></div>
        <button class="row" data-act="hard"><div class="ic">💪</div><div class="tx">Je veux éviter les coups durs</div><span class="chev">›</span></button>
      </div>
      <button class="card row" data-act="slip" style="width:100%"><div class="ic yellow">😔</div><div class="tx yellow">J’ai craqué</div><span class="chev" style="color:var(--orange)">›</span></button>
    </div>`;
  }
  home.after = () => { checkMilestone(); };
  const unitName = () => mode() === 'sucre' ? 'sucreries' : mode() === 'malbouffe' ? 'repas / grignotages' : 'produits sucrés ou gras';
  function todayMood() { const e = state.events.find(e => e.type === 'mood' && dayKey(e.t) === dayKey(now())); return e ? e.v : null; }

  function benefits() {
    return `<div class="page-head light"><button class="icon-btn" data-go="home" aria-label="Retour">←</button><h1 style="flex:1">Mes bénéfices santé</h1></div>
    <div class="wrap"><div class="card">${D.benefits.map(b => { const p = benefitPct(b), done = p >= 100;
      return `<div class="list-benefit">${ring(p, b.icon, done)}<div><div class="when">${done ? '✅ Atteint' : Math.round(p) + ' % · ' + whenLabel(b.hours)}</div><h3>${esc(b.title)}</h3><p>${esc(b.text)}</p></div></div>`; }).join('')}</div>
    <p class="muted small">Ce sont des repères généraux, qui varient d’une personne à l’autre. Ils ne remplacent pas l’avis d’un professionnel de santé.</p></div>`;
  }

  /* ---------- Recettes ---------- */
  let rFilter = 'Toutes', rQuery = '';
  function recipes() {
    const cats = ['Toutes', 'Favoris', ...new Set(D.recipes.map(r => r.cat))];
    const q = rQuery.trim().toLowerCase();
    const list = D.recipes.filter(r => (rFilter === 'Toutes' || (rFilter === 'Favoris' ? state.favs.includes(r.id) : r.cat === rFilter)) &&
      (!q || (r.title + ' ' + r.ingredients.join(' ')).toLowerCase().includes(q)));
    return `<div class="page-head"><h1>Recettes sans sucre</h1></div>
    <div style="background:var(--blue);height:18px;margin-bottom:-18px"></div>
    <div style="padding-top:14px"><div class="search"><input type="search" id="rq" placeholder="Rechercher une recette ou un ingrédient" value="${esc(rQuery)}"></div>
    <div class="filters">${cats.map(c => `<button class="chip ${c === rFilter ? 'sel' : 'ghost'}" data-act="rfilter" data-v="${esc(c)}">${c === 'Favoris' ? '❤️ ' : ''}${esc(c)}</button>`).join('')}</div>
    <div class="recipes" id="rlist">${recipeCards(list)}</div></div>`;
  }
  function recipeCards(list) {
    if (!list.length) return '<p class="muted" style="grid-column:1/-1;text-align:center;padding:30px 0">Aucune recette trouvée.</p>';
    return list.map(r => `<div class="recipe"><button class="pic" data-act="recipe" data-id="${r.id}" aria-label="${esc(r.title)}">${r.emoji}</button>
      <button class="fav" data-act="fav" data-id="${r.id}" aria-label="Favori">${state.favs.includes(r.id) ? '❤️' : '🤍'}</button>
      <button class="bd" data-act="recipe" data-id="${r.id}" style="text-align:left"><h3>${esc(r.title)}</h3><div class="meta">${r.cat} · ${r.time} min</div></button></div>`).join('');
  }
  recipes.after = () => {
    const i = $('#rq'); if (!i) return;
    i.addEventListener('input', () => { rQuery = i.value; const q = rQuery.trim().toLowerCase();
      $('#rlist').innerHTML = recipeCards(D.recipes.filter(r => (rFilter === 'Toutes' || (rFilter === 'Favoris' ? state.favs.includes(r.id) : r.cat === rFilter)) && (!q || (r.title + ' ' + r.ingredients.join(' ')).toLowerCase().includes(q)))); });
  };
  function recipeSheet(id) {
    const r = D.recipes.find(x => x.id === id); if (!r) return;
    sheet(`<div class="detail"><div style="font-size:60px">${r.emoji}</div><h2>${esc(r.title)}</h2>
      <div class="muted" style="font-weight:700">${r.cat} · ${r.time} min · ${r.serves} pers.</div>
      <h3 style="margin-top:16px">Ingrédients</h3><ul>${r.ingredients.map(i => `<li>${esc(i)}</li>`).join('')}</ul>
      <h3>Préparation</h3><ol>${r.steps.map(i => `<li>${esc(i)}</li>`).join('')}</ol>
      <div class="tipbox">💡 ${esc(r.tip)}</div>
      <button class="btn alt block" style="margin-top:16px" data-act="fav" data-id="${r.id}" data-keep="1">${state.favs.includes(r.id) ? '❤️ Retirer des favoris' : '🤍 Ajouter aux favoris'}</button></div>`);
  }

  /* ---------- Suivi (calendrier + liste) ---------- */
  let calMonth = (() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; })();
  let trackMode = 'cal';
  function track() {
    const head = `<div class="page-head"><h1 style="flex:1;text-align:center;padding-left:42px">Suivi</h1><button class="icon-btn" data-act="trackMode" aria-label="Changer d’affichage">${trackMode === 'cal' ? '☰' : '📅'}</button></div>`;
    const help = state.helpDismissed ? '' : `<div class="help-card"><button class="close" data-act="closeHelp" aria-label="Fermer">✕</button><h2>Ton espace de suivi</h2>
      <p style="margin:6px 0">Retrouve ici l’historique de ton parcours, en mode calendrier ou liste :</p>
      <p class="small" style="margin:4px 0"><span class="legend" style="margin:0"><span><i style="background:#dfe2fb"></i>jour tenu</span><span><i style="background:#ffd9d3"></i>écart</span><span><i style="background:var(--orange);border-radius:50%"></i>envie surmontée</span></span></p></div>`;
    if (trackMode === 'list') {
      const evs = [...state.events].sort((a, b) => b.t.localeCompare(a.t));
      const em = { start: '🚀', slip: '😔', win: '💪', mood: '🙂', reset: '🔄' };
      const txt = e => e.type === 'start' ? 'Début du défi' : e.type === 'slip' ? 'Écart : le compteur repart de zéro' : e.type === 'win' ? 'Envie surmontée !' : e.type === 'mood' ? 'Humeur : ' + D.moods[e.v][1] : e.type;
      return head + help + `<div class="wrap" style="padding-top:18px"><div class="card">${evs.map(e => `<div class="ev"><div class="em">${e.type === 'mood' ? D.moods[e.v][0] : em[e.type] || '•'}</div><div><b>${esc(txt(e))}</b><span>${esc(fmtDate(e.t, true))}</span></div></div>`).join('') || '<p class="muted">Rien pour l’instant. Ton parcours apparaîtra ici.</p>'}</div></div>`;
    }
    const { y, m } = calMonth;
    const title = new Date(y, m, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const first = new Date(y, m, 1), offset = (first.getDay() + 6) % 7;
    const slipDays = new Set(state.events.filter(e => e.type === 'slip').map(e => dayKey(e.t)));
    const winDays = new Set(state.events.filter(e => e.type === 'win').map(e => dayKey(e.t)));
    const firstKey = state.firstStart ? dayKey(state.firstStart) : null, today = dayKey(now());
    let cells = '';
    for (let i = 0; i < 42; i++) {
      const d = new Date(y, m, 1 - offset + i), k = dayKey(d), out = d.getMonth() !== m;
      if (i >= 35 && out) break;
      let cls = 'day' + (out ? ' out' : '');
      if (firstKey && k >= firstKey && k <= today) cls += slipDays.has(k) ? ' slip' : ' ok';
      if (k === today) cls += ' today';
      cells += `<div class="${cls}">${String(d.getDate()).padStart(2, '0')}${winDays.has(k) ? '<span class="dot"></span>' : ''}</div>`;
    }
    return `<div class="blue-bg">` + head + help + `<div class="cal-head"><button data-act="calPrev" aria-label="Mois précédent">←</button><span>${esc(title)}</span><button data-act="calNext" aria-label="Mois suivant">→</button></div>
      <div class="cal-dow">${['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di'].map(d => `<span>${d}</span>`).join('')}</div>
      <div class="cal"><div class="cal-grid">${cells}</div>
      <div class="legend"><span><i style="background:#dfe2fb"></i>jour tenu</span><span><i style="background:#ffd9d3"></i>écart</span><span><i style="background:var(--orange);border-radius:50%"></i>envie surmontée</span></div></div></div>`;
  }

  /* ---------- Groupes ---------- */
  let groups = null, groupErr = '', groupLoading = false;
  function group() {
    const head = `<div class="page-head"><h1>Défi à plusieurs</h1></div>`;
    if (!sb) return head + `<div class="wrap" style="padding-top:18px"><div class="card"><p>Le défi à plusieurs n’est pas encore activé sur cette version de l’appli.</p></div></div>`;
    if (!user) {
      return head + `<div class="wrap" style="padding-top:18px"><div class="card stack"><div style="font-size:48px">👥</div><h2>Relevez le défi ensemble</h2>
        <p>Crée un compte pour sauvegarder tes données, puis crée un groupe (famille, amis, collègues) ou rejoins-en un avec un code. Vous voyez les jours tenus de chacun, vous vous encouragez et le classement vous motive.</p>
        <p class="muted small">Seuls ton pseudo et tes statistiques (jours, économies) sont visibles par les membres de tes groupes.</p>
        <button class="btn block" data-go="account">Créer un compte ou me connecter</button></div></div>`;
    }
    if (!groups && !groupErr) { loadGroups(); }
    if (groupErr && !groups) return head + `<div class="wrap" style="padding-top:18px"><div class="card"><p class="err">${esc(groupErr)}</p><button class="btn block" data-act="reloadGroups">Réessayer</button></div></div>`;
    if (!groups) return head + '<div class="wrap" style="padding-top:18px"><p class="muted" style="text-align:center">Chargement…</p></div>';
    const daysOf = m => m.startDate ? Math.max(0, (now() - new Date(m.startDate).getTime()) / DAY) : 0;
    return head + `<div class="wrap" style="padding-top:18px">${groupErr ? `<p class="err">${esc(groupErr)}</p>` : ''}
      ${groups.map(g => {
        const ms = [...g.members].sort((a, b) => daysOf(b) - daysOf(a));
        const total = g.members.reduce((s, m) => s + (m.saved || 0), 0);
        return `<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h2>${esc(g.name)}</h2><span class="code">${esc(g.code)}</span></div>
          <div class="muted small" style="margin:6px 0 4px">${g.members.length} participant${g.members.length > 1 ? 's' : ''} · ${euro(total)} économisés ensemble</div>
          <div>${ms.map((m, i) => `<div class="member"><span class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</span>
            <div class="nm">${esc(m.name)}${m.me ? ' (moi)' : ''}<small>${m.mode ? MODES[m.mode] ? MODES[m.mode].label : '' : 'Pas encore commencé'} · record ${Math.floor(m.best || 0)} j</small></div>
            <div class="days">${Math.floor(daysOf(m))} j<small>${euro(m.saved || 0)}</small></div></div>`).join('')}</div>
          <h3 style="margin-top:16px">Le mur d’encouragements</h3>
          <div>${g.messages.slice(-6).map(m => `<div class="msg"><b>${esc(m.name)}</b><small>${esc(new Date(m.t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }))}</small><br>${esc(m.text)}</div>`).join('') || '<p class="muted small">Sois le premier à encourager le groupe 👏</p>'}</div>
          <form class="inline-form" data-form="msg" data-id="${g.id}"><input type="text" name="text" maxlength="280" placeholder="Un mot d’encouragement…" autocomplete="off" required><button class="btn sm" type="submit">Envoyer</button></form>
          <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn alt sm" data-act="shareGroup" data-id="${g.id}">📤 Inviter</button><button class="btn alt sm" data-act="leaveGroup" data-id="${g.id}">Quitter</button></div></div>`;
      }).join('')}
      <div class="card"><div class="tabs-sw"><button class="on" data-act="gtab" data-v="create">Créer un groupe</button><button data-act="gtab" data-v="join">Rejoindre</button></div>
        <form data-form="gcreate" id="gform-create"><input type="text" name="name" maxlength="40" placeholder="Nom du groupe (ex : Famille sans sucre)" required><button class="btn block" style="margin-top:12px" type="submit">Créer le groupe</button></form>
        <form data-form="gjoin" id="gform-join" class="hidden"><input type="text" name="code" maxlength="10" placeholder="Code à 6 caractères" style="text-transform:uppercase" required><button class="btn block" style="margin-top:12px" type="submit">Rejoindre</button></form>
      </div></div>`;
  }
  group.after = async () => {
    const code = routeParams().get('code') || store.get(PENDING);
    if (code && user) {
      store.del(PENDING); history.replaceState(null, '', '#/group');
      try { await rpc('join_group', { p_code: code }); toast('Groupe rejoint 🎉'); groups = null; render(); } catch (e) { groupErr = e.message; render(); }
    }
  };
  async function loadGroups() {
    if (groupLoading) return; groupLoading = true;
    try { await pushState(); groups = await rpc('get_my_groups'); groupErr = ''; }
    catch (e) { groupErr = 'Impossible de charger les groupes : ' + e.message; }
    groupLoading = false;
    if (route() === 'group') render();
  }

  /* ---------- Compte ---------- */
  let authTab = 'login', authErr = '';
  function account() {
    const head = `<div class="page-head"><h1>Compte</h1></div><div class="wrap" style="padding-top:18px">`;
    let acc;
    if (!sb) {
      acc = `<div class="card"><h2>Comptes indisponibles</h2><p class="muted" style="margin:0">Cette version fonctionne sans compte : tes données restent sur cet appareil. Utilise « Exporter » ci-dessous pour les sauvegarder.</p></div>`;
    } else if (user) {
      acc = `<div class="card stack"><h2>Bonjour ${esc(user.name)} 👋</h2><p class="muted" style="margin:0">${esc(user.email)}</p>
        <p class="small" style="margin:0">${syncStatus === 'offline' ? '⚠️ Hors-ligne : synchronisation en attente' : '✅ Données sauvegardées sur ton compte'}</p>
        <button class="btn alt block" data-act="syncNow">Synchroniser maintenant</button>
        <button class="btn ghost block" data-act="logout">Me déconnecter</button></div>`;
    } else {
      acc = `<div class="card"><h2>Sauvegarde ton défi</h2><p class="muted" style="margin-top:0">Un compte permet de retrouver tes données sur un autre téléphone et de jouer à plusieurs. C’est facultatif : l’appli fonctionne aussi sans.</p>
        <div class="tabs-sw"><button class="${authTab === 'login' ? 'on' : ''}" data-act="authTab" data-v="login">Connexion</button><button class="${authTab === 'register' ? 'on' : ''}" data-act="authTab" data-v="register">Créer un compte</button></div>
        <form data-form="auth">${authTab === 'register' ? '<label class="label" for="a-name">Prénom ou pseudo</label><input id="a-name" type="text" name="name" maxlength="30" autocomplete="nickname" required>' : ''}
          <label class="label" for="a-mail">E-mail</label><input id="a-mail" type="email" name="email" autocomplete="email" required>
          <label class="label" for="a-pw">Mot de passe ${authTab === 'register' ? '(8 caractères min.)' : ''}</label><input id="a-pw" type="password" name="password" minlength="${authTab === 'register' ? 8 : 1}" autocomplete="${authTab === 'register' ? 'new-password' : 'current-password'}" required>
          ${authErr ? `<div class="err">${esc(authErr)}</div>` : ''}
          <button class="btn block" style="margin-top:16px" type="submit">${authTab === 'register' ? 'Créer mon compte' : 'Me connecter'}</button></form></div>`;
    }
    return head + acc + `
      <div class="card stack"><h3>Mon défi</h3>
        <label class="label" for="p-name" style="margin-top:0">Mon prénom ou pseudo</label><input id="p-name" type="text" data-change="name" maxlength="30" value="${esc(state.name)}" placeholder="Prénom">
        <label class="label" for="p-mode">Mon défi</label><select id="p-mode" data-change="mode"><option value="">–</option>${Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${state.mode === k ? 'selected' : ''}>${v.emoji} ${v.label}</option>`).join('')}</select>
        <button class="btn alt block" data-act="diag">📝 ${state.diag ? 'Refaire' : 'Faire'} mon diagnostic</button></div>
      <div class="card stack"><h3>Mes données</h3>
        <button class="btn alt block" data-act="export">⬇️ Exporter mes données</button>
        <label class="btn alt block" style="cursor:pointer">⬆️ Importer une sauvegarde<input type="file" accept="application/json" data-change="import" hidden></label>
        <button class="btn ghost block" data-act="reset" style="color:var(--red);border-color:var(--red)">Tout effacer sur cet appareil</button>
        ${user ? '<button class="btn ghost block" data-act="deleteAccount" style="color:var(--red);border-color:var(--red)">Supprimer mon compte</button>' : ''}</div>
      <div class="card"><h3>Installer l’application</h3><p class="muted small" style="margin:8px 0 0">Sur iPhone : Partager → « Sur l’écran d’accueil ». Sur Android / Chrome : menu ⋮ → « Installer l’application ».</p>
        <p class="muted small">Mois Sans est un outil de motivation, pas un dispositif médical. En cas de troubles du comportement alimentaire, de diabète ou de doute, parle-en à un professionnel de santé.</p></div></div>`;
  }

  /* ---------- Feuilles / modales ---------- */
  let cravingTimer = null, diag = null;
  function sheet(html, opts = {}) {
    const o = $('#overlay'), again = !o.hidden;
    o.innerHTML = `<div class="sheet ${opts.cls || ''} ${again ? 'noanim' : ''}" role="dialog" aria-modal="true"><button class="close" data-act="close" aria-label="Fermer">✕</button>${html}</div>`;
    o.hidden = false; o.querySelector('.sheet').scrollTop = 0;
  }
  function closeSheet() { $('#overlay').hidden = true; $('#overlay').innerHTML = ''; clearInterval(cravingTimer); cravingTimer = null; diag = null; }
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2800); }

  /* Diagnostic */
  function diagSheet() {
    if (!diag) diag = { step: 0, answers: Object.assign({}, state.diag ? state.diag.answers : {}) };
    const qs = D.quiz, q = qs[diag.step];
    if (!q) return diagResult();
    const a = diag.answers[q.id];
    const pct = diag.step / qs.length * 100;
    const opts = q.options.map((o, i) => {
      const label = typeof o === 'string' ? o : o.label, sub = typeof o === 'string' ? '' : o.sub;
      const val = typeof o === 'string' ? i : o.value;
      const sel = q.type === 'multi' ? (a || []).includes(i) : a === val;
      return `<button class="opt ${sel ? 'sel' : ''}" data-act="dopt" data-i="${i}">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
    }).join('');
    const canNext = q.type === 'multi' ? true : a !== undefined;
    sheet(`<div class="muted" style="color:#fff;opacity:.8;font-weight:700">Question ${diag.step + 1} / ${qs.length}</div>
      <div class="progress"><i style="width:${pct}%"></i></div>
      <h2>${esc(q.title)}</h2>${q.hint ? `<p class="quiz-hint">${esc(q.hint)}</p>` : ''}${opts}
      <div style="display:flex;gap:10px;margin-top:18px">${diag.step > 0 ? '<button class="btn alt" style="background:rgba(255,255,255,.2);color:#fff" data-act="dprev">Retour</button>' : ''}
      <button class="btn yellow" style="flex:1" data-act="dnext" ${canNext ? '' : 'disabled'}>${diag.step === qs.length - 1 ? 'Voir mon résultat' : 'Suivant'}</button></div>`, { cls: 'full blue' });
  }
  function diagResult() {
    const saved = { diag: state.diag, mode: state.mode };
    state.diag = { answers: diag.answers, date: new Date().toISOString() }; state.mode = diag.answers.goal || 'both';
    const w = weekly();
    state.diag = saved.diag; state.mode = saved.mode;
    const level = w.items < 7 ? ['Léger', 'Tu consommes peu : le défi sera plus facile, et il t’aidera à garder le cap.'] :
      w.items < 21 ? ['Modéré', 'Une consommation régulière : tu devrais sentir de vrais effets en quelques jours.'] :
      ['Élevé', 'Beaucoup d’habitudes à changer, mais aussi beaucoup à gagner. Avance étape par étape et appuie-toi sur les recettes.'];
    const tips = (diag.answers.when || []).map(i => D.tips.when[i]).filter(Boolean);
    const conf = diag.answers.confidence;
    sheet(`<h2>Ton diagnostic</h2>
      <div class="result-card"><div>Niveau de consommation</div><div class="result-big">${level[0]}</div><p style="margin:8px 0 0">${level[1]}</p></div>
      <div class="result-card"><b>Chaque semaine, tu consommes environ</b><div style="font-size:26px;font-weight:800;margin-top:4px">${Math.round(w.items)} produits · ${euro(w.spend)}</div>
        <div style="opacity:.85">soit environ ${euro(w.spend * 52)} par an (estimation).</div></div>
      ${tips.length ? `<div class="result-card"><b>Tes moments à risque</b>${tips.map(t => `<p style="margin:8px 0 0">• ${esc(t)}</p>`).join('')}</div>` : ''}
      ${conf <= 1 ? '<p>Tu hésites un peu ? C’est normal. Commence par un jour à la fois : l’appli est là pour t’encourager.</p>' : '<p>Tu es prêt·e. Tu peux le faire ! 💪</p>'}
      <button class="btn yellow block" data-act="dfinish">${state.startDate ? 'Enregistrer' : 'Commencer mon défi'}</button>`, { cls: 'full blue' });
  }

  /* Envie de craquer */
  function cravingSheet() {
    const reasons = state.reasons.length ? `<p class="small muted" style="margin:10px 0 4px">Tu m’as dit que tu te lances pour :</p><div class="chips">${state.reasons.map(r => `<span class="chip">${esc(r)}</span>`).join('')}</div>` : '';
    const alts = D.alternatives.slice().sort(() => Math.random() - .5).slice(0, 4);
    sheet(`<h2>Respire, ça va passer 💛</h2>
      <div class="quote">“${esc(pick(D.encouragements))}”</div>
      <div class="breath" id="breath">Inspire…</div>
      <div class="timer" id="ctimer">10:00</div><p class="muted" style="text-align:center;margin:0">En général, une envie retombe en 10 à 15 minutes. Laisse le minuteur tourner.</p>
      ${reasons}
      ${state.reward ? `<p class="small" style="margin:14px 0 0">🎁 N’oublie pas ta récompense : <b>${esc(state.reward)}</b></p>` : ''}
      <h3 style="margin-top:18px">En attendant, essaie :</h3><div class="alts">${alts.map(a => `<div>${esc(a)}</div>`).join('')}</div>
      <div class="stack" style="margin-top:20px"><button class="btn green block" data-act="won">💪 J’ai tenu bon !</button>
      <button class="btn alt block" data-act="another">Une autre idée / un autre message</button>
      <button class="btn ghost block" data-act="slip" style="color:#8a6a00;border-color:var(--orange)">J’ai craqué</button></div>`, { cls: 'craving' });
    const end = now() + 600000;
    clearInterval(cravingTimer);
    const tick = () => {
      const left = Math.max(0, Math.round((end - now()) / 1000)), t = $('#ctimer'), b = $('#breath');
      if (!t) return clearInterval(cravingTimer);
      t.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
      const s = (600 - left) % 10; b.textContent = s < 4 ? 'Inspire…' : 'Expire…';
      if (left === 0) { clearInterval(cravingTimer); t.textContent = '🎉'; b.textContent = 'Bravo !'; }
    };
    cravingTimer = setInterval(tick, 1000);
  }

  function slipSheet() {
    const b = bestDays();
    sheet(`<h2>Pas de panique 💛</h2><p>Un écart n’efface pas tout ce que tu as accompli : ton record de <b>${b < 1 ? Math.floor(b * 24) + ' h' : Math.floor(b) + ' jours'}</b> est conservé, tout comme les économies déjà réalisées.</p>
      <p>Ce qui compte, c’est de repartir. Qu’est-ce qui s’est passé ? Le noter t’aidera à mieux l’anticiper.</p>
      <div class="chips" id="slipwhy">${['Stress', 'Ennui', 'Soirée / repas', 'Fatigue', 'Tentation', 'Autre'].map(x => `<button class="chip ghost" data-act="slipwhy" data-v="${x}">${x}</button>`).join('')}</div>
      <div class="stack" style="margin-top:20px"><button class="btn block" data-act="doSlip">Je repars de zéro maintenant</button><button class="btn alt block" data-act="close">Annuler</button></div>`);
  }
  let slipReason = '';

  function hardSheet() {
    sheet(`<h2>Éviter les coups durs 💪</h2><p class="muted" style="margin-top:0">Prépare-toi aux situations difficiles :</p>
      ${D.hardMoments.map(([t, x]) => `<div class="card" style="padding:14px 16px;margin-bottom:10px"><b>${esc(t)}</b><p style="margin:6px 0 0;font-size:15px">${esc(x)}</p></div>`).join('')}`);
  }
  function infoSheet() {
    sheet(`<h2>Mois Sans</h2><p>Un compteur de jours depuis ton dernier écart, tes économies, les bénéfices attendus, un coup de pouce quand l’envie est trop forte, des recettes, et la possibilité de relever le défi à plusieurs.</p>
      <p class="muted small">Les bénéfices affichés sont des repères généraux, et les économies une estimation basée sur ton diagnostic. L’appli ne remplace pas un avis médical ou diététique.</p>`);
  }
  function statsSheet() {
    const w = weekly(), s = savings();
    sheet(`<h2>Mes économies</h2><div class="card"><p style="margin:0">Depuis ton départ : <b>${s.items}</b> ${esc(unitName())} évités et <b>${euro(s.money)}</b> économisés.</p></div>
      <div class="card"><p style="margin:0">Estimation basée sur ton diagnostic : <b>${Math.round(w.items)}</b> produits et <b>${euro(w.spend)}</b> par semaine, soit environ <b>${euro(w.spend * 52)}</b> sur un an.</p></div>
      <button class="btn alt block" data-act="diag">Ajuster mon diagnostic</button>`);
  }
  function checkMilestone() {
    const d = Math.floor(elapsedDays());
    const m = D.milestones.filter(x => d >= x && x > (state.celebrated || 0)).pop();
    if (m && state.startDate && $('#overlay').hidden) {
      state.celebrated = m; save(false);
      sheet(`<div class="confetti">🎉</div><h2 style="text-align:center">${m} jour${m > 1 ? 's' : ''} !</h2><p style="text-align:center">Bravo, ça fait ${m} jour${m > 1 ? 's' : ''} que tu tiens. ${m >= 30 ? 'Le défi est réussi ! 🏆' : 'Continue comme ça.'}</p>${state.reward && m >= 30 ? `<p style="text-align:center">Tu as gagné : <b>${esc(state.reward)}</b> 🎁</p>` : ''}<button class="btn block" data-act="close">Merci !</button>`);
    }
  }

  /* ---------- Événements ---------- */
  const startChallenge = () => { const t = new Date().toISOString(); state.startDate = t; state.firstStart = state.firstStart || t; addEvent('start'); state.celebrated = 0; save(); };

  document.addEventListener('click', async e => {
    const goBtn = e.target.closest('[data-go]');
    if (goBtn) { e.preventDefault(); go(goBtn.dataset.go); closeSheet(); return; }
    if (e.target.id === 'overlay') { closeSheet(); return; }
    const el = e.target.closest('[data-act]'); if (!el) return;
    const act = el.dataset.act, d = el.dataset;
    switch (act) {
      case 'close': closeSheet(); break;
      case 'craving': cravingSheet(); break;
      case 'another': cravingSheet(); break;
      case 'won': addEvent('win'); save(); closeSheet(); toast('Bravo, une envie de moins ! 💪'); render(); break;
      case 'slip': slipReason = ''; slipSheet(); break;
      case 'slipwhy': slipReason = d.v; document.querySelectorAll('#slipwhy .chip').forEach(c => { c.classList.toggle('sel', c.dataset.v === d.v); c.classList.toggle('ghost', c.dataset.v !== d.v); }); break;
      case 'doSlip': {
        const t = new Date().toISOString(); if (!state.firstStart) state.firstStart = t;
        addEvent('slip', slipReason ? { why: slipReason } : {}); state.startDate = t; state.celebrated = 0; save(); closeSheet(); toast('On repart ! Tu peux le refaire 💛'); render(); break; }
      case 'hard': hardSheet(); break;
      case 'info': infoSheet(); break;
      case 'statsInfo': statsSheet(); break;
      case 'startNow': startChallenge(); if (!state.diag) { diag = null; diagSheet(); } render(); break;
      case 'editStart':
        sheet(`<h2>Date de départ</h2><p class="muted" style="margin-top:0">Quand as-tu mangé du sucre ou de la malbouffe pour la dernière fois ?</p><form data-form="start"><input type="datetime-local" name="d" value="${toLocalInput(state.startDate)}" max="${toLocalInput(now())}" required><button class="btn block" style="margin-top:14px" type="submit">Enregistrer</button></form>`); break;
      case 'reward':
        sheet(`<h2>Ma récompense</h2><p class="muted" style="margin-top:0">Choisis une récompense (non alimentaire !) pour la fin du défi.</p><form data-form="reward"><input type="text" name="r" maxlength="80" value="${esc(state.reward)}" placeholder="Ex : un massage, un livre, un week-end…"><button class="btn block" style="margin-top:14px" type="submit">Enregistrer</button></form>`); break;
      case 'addReason': if (!state.reasons.includes(d.v)) { state.reasons.push(d.v); save(); render(); } break;
      case 'delReason': state.reasons.splice(+d.i, 1); save(); render(); break;
      case 'mood': {
        state.events = state.events.filter(x => !(x.type === 'mood' && dayKey(x.t) === dayKey(now())));
        addEvent('mood', { v: +d.i }); save(); render(); break; }
      case 'diag': diag = null; diagSheet(); break;
      case 'dopt': {
        const q = D.quiz[diag.step], i = +d.i;
        if (q.type === 'multi') { const a = diag.answers[q.id] || []; diag.answers[q.id] = a.includes(i) ? a.filter(x => x !== i) : [...a, i]; }
        else diag.answers[q.id] = typeof q.options[i] === 'string' ? i : q.options[i].value;
        const sc = $('#overlay .sheet').scrollTop; diagSheet(); $('#overlay .sheet').scrollTop = sc; break; }
      case 'dnext': diag.step++; diagSheet(); break;
      case 'dprev': diag.step--; diagSheet(); break;
      case 'dfinish': {
        state.diag = { answers: diag.answers, date: new Date().toISOString() };
        state.mode = diag.answers.goal || state.mode || 'both';
        if (!state.startDate) startChallenge(); else save();
        closeSheet(); render(); toast('Diagnostic enregistré ✅'); break; }
      case 'rfilter': rFilter = d.v; render(); break;
      case 'recipe': recipeSheet(d.id); break;
      case 'fav': {
        e.stopPropagation();
        state.favs = state.favs.includes(d.id) ? state.favs.filter(x => x !== d.id) : [...state.favs, d.id]; save();
        if (d.keep) recipeSheet(d.id); else render(); break; }
      case 'trackMode': trackMode = trackMode === 'cal' ? 'list' : 'cal'; render(); break;
      case 'closeHelp': state.helpDismissed = true; save(false); render(); break;
      case 'calPrev': calMonth = calMonth.m ? { y: calMonth.y, m: calMonth.m - 1 } : { y: calMonth.y - 1, m: 11 }; render(); break;
      case 'calNext': calMonth = calMonth.m < 11 ? { y: calMonth.y, m: calMonth.m + 1 } : { y: calMonth.y + 1, m: 0 }; render(); break;
      case 'authTab': authTab = d.v; authErr = ''; render(); break;
      case 'logout': await signOutLocal(); render(); break;
      case 'syncNow': await pushState(); toast(syncStatus === 'ok' ? 'Synchronisé ✅' : 'Hors-ligne'); render(); break;
      case 'deleteAccount':
        if (confirm('Supprimer définitivement ton compte et ses données en ligne ? Les données de ce téléphone sont conservées.')) {
          try { await rpc('delete_account'); await signOutLocal(); toast('Compte supprimé'); } catch (er) { toast(er.message); }
          render();
        } break;
      case 'export': {
        const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'mois-sans-sauvegarde.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); break; }
      case 'reset':
        if (confirm('Effacer toutes les données de cet appareil ? Cette action est irréversible.')) { state = defaults(); save(); toast('Données effacées'); render(); } break;
      case 'gtab':
        document.querySelectorAll('.tabs-sw button').forEach(b => b.classList.toggle('on', b === el));
        $('#gform-create').classList.toggle('hidden', d.v !== 'create'); $('#gform-join').classList.toggle('hidden', d.v !== 'join'); break;
      case 'reloadGroups': groupErr = ''; groups = null; render(); break;
      case 'shareGroup': {
        const g = groups.find(x => x.id === d.id), url = location.origin + location.pathname + '#/group?code=' + g.code;
        const text = `Rejoins mon défi « ${g.name} » sur Mois Sans ! Code : ${g.code}`;
        if (navigator.share) { try { await navigator.share({ title: 'Mois Sans', text, url }); } catch (_) {} }
        else { try { await navigator.clipboard.writeText(text + ' ' + url); toast('Invitation copiée 📋'); } catch (_) { toast('Code : ' + g.code); } }
        break; }
      case 'leaveGroup':
        if (confirm('Quitter ce groupe ?')) { try { await rpc('leave_group', { p_group: d.id }); groups = null; render(); } catch (er) { toast(er.message); } } break;
    }
  });

  document.addEventListener('submit', async e => {
    const f = e.target.closest('[data-form]'); if (!f) return;
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    try {
      switch (f.dataset.form) {
        case 'reason': { const r = (v.r || '').trim(); if (r && !state.reasons.includes(r)) { state.reasons.push(r); save(); render(); } break; }
        case 'reward': state.reward = (v.r || '').trim(); save(); closeSheet(); render(); break;
        case 'start': {
          const t = new Date(v.d); if (isNaN(t) || t.getTime() > now()) { toast('Date invalide'); break; }
          state.startDate = t.toISOString();
          if (!state.firstStart || t < new Date(state.firstStart)) state.firstStart = t.toISOString();
          state.celebrated = Math.max(0, D.milestones.filter(x => x <= elapsedDays()).pop() || 0);
          save(); closeSheet(); render(); break; }
        case 'auth': {
          authErr = '';
          if (authTab === 'register') {
            const { data, error } = await sb.auth.signUp({ email: v.email.trim(), password: v.password, options: { data: { name: (v.name || '').trim().slice(0, 30) } } });
            if (error) throw new Error(frErr(error));
            if (!data.session) { authErr = '✉️ Compte créé ! Clique sur le lien reçu par e-mail pour le confirmer, puis connecte-toi.'; authTab = 'login'; render(); break; }
            await afterLogin(data.user);
          } else {
            const { data, error } = await sb.auth.signInWithPassword({ email: v.email.trim(), password: v.password });
            if (error) throw new Error(frErr(error));
            await afterLogin(data.user);
          }
          groups = null; toast('Connecté ✅');
          if (store.get(PENDING)) go('group'); else render();
          break; }
        case 'gcreate': { const r = await rpc('create_group', { p_name: v.name }); groups = null; toast('Groupe créé 🎉 Code : ' + r.code); render(); break; }
        case 'gjoin': { await rpc('join_group', { p_code: v.code }); groups = null; toast('Groupe rejoint 🎉'); render(); break; }
        case 'msg': { await rpc('post_message', { p_group: f.dataset.id, p_text: v.text }); groups = await rpc('get_my_groups'); render(); break; }
      }
    } catch (err) {
      if (f.dataset.form === 'auth') { authErr = err.message; render(); } else toast(err.message);
    }
  });

  document.addEventListener('change', e => {
    const el = e.target.closest('[data-change]'); if (!el) return;
    if (el.dataset.change === 'name') { state.name = el.value.trim(); save(); }
    if (el.dataset.change === 'mode') { state.mode = el.value || null; save(); toast('Défi mis à jour'); }
    if (el.dataset.change === 'import' && el.files[0]) {
      const rd = new FileReader();
      rd.onload = () => { try { const s = JSON.parse(rd.result); if (s.v !== 1 || !Array.isArray(s.events)) throw 0; state = Object.assign(defaults(), s); save(); toast('Sauvegarde importée ✅'); render(); } catch (_) { toast('Fichier invalide'); } };
      rd.readAsText(el.files[0]);
    }
  });

  /* ---------- Démarrage ---------- */
  function updateLive() {
    document.querySelectorAll('[data-live]').forEach(el => {
      const k = el.dataset.live, s = savings();
      if (k === 'counter' && state.startDate) el.innerHTML = fmtDur(elapsedMs());
      if (k === 'items' && s) el.textContent = s.items;
      if (k === 'money' && s) el.textContent = euro(s.money);
    });
  }
  window.addEventListener('hashchange', () => { closeSheet(); render(); });
  setInterval(updateLive, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { updateLive(); if (route() === 'home') checkMilestone(); } });

  // Lien d'invitation : #/group?code=XXXXXX
  if (sb && route() === 'group' && routeParams().get('code') && !user) { store.set(PENDING, routeParams().get('code').toUpperCase()); go('account'); authTab = 'register'; }
  render();
  if (!state.welcomed && !state.startDate && route() === 'home') {
    state.welcomed = true; save(false);
    sheet(`<div style="font-size:56px">🥦</div><h2>Bienvenue !</h2><p>Relève le défi d’un mois sans sucre et/ou sans malbouffe. En 2 minutes, un petit diagnostic pour personnaliser tes économies et tes conseils.</p>
      <div class="stack"><button class="btn block" data-act="diag">📝 Faire mon diagnostic</button><button class="btn alt block" data-act="startNow">Commencer directement</button></div>`);
  }
  if (sb) {
    sb.auth.getSession().then(({ data }) => {
      if (data.session) { user = asUser(data.session.user); pushState(); if (route() === 'account' || route() === 'group') render(); }
    }).catch(() => {});
    sb.auth.onAuthStateChange((ev, session) => { if (ev === 'SIGNED_OUT') { user = null; groups = null; } else if (session && !user) user = asUser(session.user); });
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
