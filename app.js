{
const CFG = window.TRIP_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 存在手機上的資料都加前綴，避免和同網域其他網站混在一起
const NS = 'banianji:';
const store = {
  get(k, d) { try { const v = localStorage.getItem(NS + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch {} },
  del(...ks) { ks.forEach(k => { try { localStorage.removeItem(NS + k); } catch {} }); }
};
// 只允許 http(s) 連結；其他（例如 javascript:）一律不當連結
const safeUrl = u => { if (!u) return ''; try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
const telNum = n => { const t = String(n ?? '').replace(/[^\d+#*]/g, ''); return /\d{3,}/.test(t) ? t : ''; };
const link = (url, text) => { const u = safeUrl(url); return u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text); };

const AREAS = { fenqihu: '奮起湖', shizhuo: '石棹', alishan: '阿里山', zhushan: '祝山', mianyue: '眠月線' };
const C = { trip: null, spots: [], tracks: [], stamps: [], tasks: [], checklist: [], safety: null, handbook: '', memories: null, archive: null, track: null };
let live = store.get('live', null);
let liveAt = store.get('liveAt', 0);
let liveError = false;

/* ---------- 讀內容 ---------- */
async function loadJSON(name) {
  try { const r = await fetch('content/' + name, { cache: 'no-cache' }); return r.ok ? await r.json() : null; } catch { return null; }
}
async function loadContent() {
  const [trip, spots, audio, passport, tasks, checklist, safety, audioFiles, memories, archive, gpx, hb] = await Promise.all([
    loadJSON('trip.json'), loadJSON('spots.json'), loadJSON('audio.json'), loadJSON('passport.json'),
    loadJSON('photo-tasks.json'), loadJSON('checklist.json'), loadJSON('safety.json'), loadJSON('audio-files.json'),
    loadJSON('memories.json'), loadJSON('archive.json'),
    fetch('content/track.gpx', { cache: 'no-cache' }).then(r => r.ok ? r.text() : '').catch(() => ''),
    fetch('content/handbook.md', { cache: 'no-cache' }).then(r => r.ok ? r.text() : '').catch(() => '')
  ]);
  C.trip = trip || { stops: [], days: [] };
  C.spots = spots?.spots || [];
  const af = audioFiles?.files || {};
  C.tracks = (audio?.tracks || []).map(t => ({ ...t, file: af[t.id] || null }));
  C.stamps = passport?.stamps || [];
  C.tasks = tasks?.tasks || [];
  C.checklist = checklist?.groups || [];
  C.safety = safety;
  C.handbook = hb;
  C.memories = memories;
  C.archive = archive;
  C.track = gpx ? parseGpx(gpx) : null;
}

/* ---------- 即時資料 ---------- */
let pulling = false, fails = 0, nextPullAt = 0;
async function pull(force) {
  if (!CFG.LIVE_URL || pulling) return;
  if (!force && Date.now() < nextPullAt) return;   // 連續失敗時拉長間隔
  pulling = true;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(CFG.LIVE_URL, { cache: 'no-store', signal: ctl.signal });
    if (!r.ok) throw new Error(r.status);
    const data = await r.json();
    if (live?.updatedAt && data.updatedAt && data.updatedAt < live.updatedAt) throw new Error('stale');
    live = data; liveAt = Date.now(); liveError = false; fails = 0; nextPullAt = 0;
    store.set('live', live); store.set('liveAt', liveAt);
  } catch {
    liveError = true; fails++;
    nextPullAt = Date.now() + Math.min(120000, 5000 * 2 ** fails) * (0.75 + Math.random() / 2);
  } finally { clearTimeout(timer); pulling = false; }
  showSync();
  render(true);
}

/* ---------- 要密碼的動作（POST） ---------- */
async function post(body) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(CFG.LIVE_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: ctl.signal });
    return await r.json();
  } finally { clearTimeout(timer); }
}
// 分組電話只留到旅行結束後一天，或最多 7 天
const TEAM_TTL = 7 * 864e5;
const tripOver = () => { const d = C.trip?.dates?.at(-1); return d ? Date.now() > new Date(d + 'T23:59:59+08:00').getTime() + 864e5 : false; };
function teamValid() {
  const t = store.get('team', null);
  if (!t || tripOver() || Date.now() - (t.savedAt || 0) > TEAM_TTL) { if (t) store.del('team', 'teamKey'); return null; }
  return t.list;
}
let teamGen = 0;
async function fetchTeam(key) {
  const gen = ++teamGen;
  try {
    const j = await post({ type: 'team', key });
    if (gen !== teamGen) return;            // 期間按了清除，就丟掉這次結果
    if (j.ok) { store.set('teamKey', key); store.set('team', { list: j.team, savedAt: Date.now() }); store.del('teamError'); }
    else { store.del('team', 'teamKey'); store.set('teamError', j.error || '密碼不對'); }
  } catch { if (gen === teamGen) store.set('teamError', '連不上，等有訊號再試'); }
  render();
}
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return '剛剛';
  if (m < 60) return m + ' 分鐘前';
  const h = Math.round(m / 60);
  return h < 24 ? h + ' 小時前' : Math.round(h / 24) + ' 天前';
}
function showSync() {
  const el = $('#sync');
  if (!CFG.LIVE_URL) { el.textContent = '預設行程'; el.dataset.state = 'local'; return; }
  if (!liveAt) { el.textContent = liveError ? '連不上，顯示預設行程' : '更新中'; el.dataset.state = liveError ? 'off' : 'wait'; return; }
  el.textContent = (liveError || !navigator.onLine ? '離線，資料是 ' : '更新於 ') + ago(liveAt);
  el.dataset.state = liveError || !navigator.onLine ? 'off' : 'on';
}

function stops() {
  const base = C.trip.stops || [];
  if (!live?.stops?.length) return base;
  const byId = Object.fromEntries(base.map(s => [s.id, s]));
  return live.stops.map(s => ({ ...byId[s.id], ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== '' && v !== null)) }));
}
const mode = () => live?.mode || (Date.now() > new Date('2027-01-18T00:00:00+08:00') ? '旅遊後' : '出發前');

/* ---------- 畫面 ---------- */
const views = {
  today() {
    const list = stops().filter(s => s.status !== '取消');
    const curId = live?.current || '';
    const i = list.findIndex(s => s.id === curId);
    const cur = list[i], next = i >= 0 ? list[i + 1] : list[0];
    const notices = live?.notices || [];
    const pinned = notices.filter(n => n.pinned), rest = notices.filter(n => !n.pinned).slice(0, 3);
    const days = C.trip.days || [];
    return `
      <section class="now">
        ${cur ? `<p class="label">現在</p><h1>${esc(cur.title)}</h1>${cur.place ? `<p class="place">${esc(cur.place)}</p>` : ''}` :
          `<p class="label">${mode() === '出發前' ? '出發前' : '行程'}</p><h1>${esc(C.trip.title || '')}</h1><p class="place">${esc((days[0]?.label || ''))}</p>`}
        ${next ? `<div class="next"><p class="label">下一站</p><p class="next-time">${esc(next.time)}</p><p class="next-title">${esc(next.title)}</p>
          ${next.meet ? `<p class="meet">集合：${esc(next.meet)}</p>` : ''}${next.note ? `<p class="note">${esc(next.note)}</p>` : ''}</div>` : ''}
      </section>
      ${pinned.concat(rest).length ? `<section class="notices"><h2>公告</h2>${pinned.concat(rest).map(n => `
        <article class="notice${n.pinned ? ' pinned' : ''}"><p>${esc(n.text)}</p><time>${esc(fmtTime(n.at))}</time></article>`).join('')}</section>` : ''}
      ${days.map(d => `<section class="day"><h2>${esc(d.label)}</h2><ol class="stops">${list.filter(s => s.day === d.day).map(s => `
        <li class="stop${s.id === curId ? ' current' : ''}${s.status === '完成' ? ' done' : ''}">
          <span class="t">${esc(s.time)}</span><span class="s">${esc(s.title)}${s.note ? `<small>${esc(s.note)}</small>` : ''}</span>
        </li>`).join('')}</ol></section>`).join('')}`;
  },

  explore() {
    if (!C.spots.length) return empty('景點內容還在準備中。');
    return `<p class="map-link"><a class="button" href="#map">看地圖</a></p>` + Object.entries(AREAS).map(([a, name]) => {
      const sp = C.spots.filter(s => s.area === a);
      return sp.length ? `<section class="area"><h2>${esc(name)}</h2><ul class="spots">${sp.map(s => `
        <li><a href="#spot/${esc(s.id)}"><strong>${esc(s.name)}</strong><span>${esc(s.oneLine)}</span></a></li>`).join('')}</ul></section>` : '';
    }).join('');
  },

  spot(id) {
    const s = C.spots.find(x => x.id === id);
    if (!s) return empty('找不到這個景點。');
    const tr = C.tracks.find(t => t.id === s.audioId);
    return `<article class="spot">
      <p class="label">${esc(AREAS[s.area] || '')}</p><h1>${esc(s.name)}</h1><p class="lead">${esc(s.oneLine)}</p>
      ${tr ? trackBlock(tr) : ''}
      ${(s.story || []).map(p => `<p>${esc(p)}</p>`).join('')}
      ${s.lookFor?.length ? `<h2>到現場找找看</h2><ul>${s.lookFor.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${s.practical ? `<h2>實用資訊</h2><p>${esc(s.practical)}</p>` : ''}
      ${s.geo ? `<p><a class="button" href="${esc(gmap(s.geo))}" target="_blank" rel="noopener">用 Google 地圖開啟</a></p>` : ''}
      ${sources(s.sources)}
      <p><a href="#explore">回景點列表</a></p></article>`;
  },

  book() {
    const M = C.memories, T = C.trip;
    if (!M) return empty('紀念冊要等旅行回來後才會有內容。');
    const g = T.group?.name || '', issue = T.issue ? `第${'一二三四五六七八九十'[T.issue - 1] || T.issue}期` : '';
    const msgs = live?.messages || [];
    const chapters = (M.chapters || []).filter(c => c.photos?.length || c.text);
    const photoCount = chapters.reduce((n, c) => n + c.photos.length, 0);
    const got = Object.keys(store.get('stamps', {})).length;
    const stats = [['天', T.days?.length], ['人', T.people], ['張照片', photoCount], ['則留言', msgs.length], ['個章（這支手機）', got]].filter(([, v]) => v);
    setTimeout(drawElev, 0);
    return `<article class="book">
      <header class="book-cover">${img(M.cover?.photo, M.cover?.caption)}
        <div class="book-title"><p class="issue">${esc(g)} ${esc(issue)}</p><h1>${esc(T.title)}</h1><p class="dates">${esc(fmtRange(T.dates))}</p></div></header>
      ${M.sample ? `<p class="sample-note">${esc(M.sampleNote || '示範內容')}</p>` : ''}
      <dl class="book-stats">${stats.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      ${chapters.map(c => `<section class="chapter"><p class="chapter-date">${esc(fmtDay(c.date))}</p><h2>${esc(c.title)}</h2>
        ${c.text ? `<p class="chapter-text">${esc(c.text)}</p>` : ''}
        ${c.photos.length ? `<div class="photos n-${Math.min(c.photos.length, 4)}">${c.photos.map(p => `<figure>${img(p.file, p.caption)}
          ${p.caption || p.by ? `<figcaption>${esc(p.caption)}${p.by ? `<span class="by">${esc(p.by)}</span>` : ''}</figcaption>` : ''}</figure>`).join('')}</div>` : ''}
      </section>`).join('')}
      ${C.track ? `<section class="track-chart"><h2>走了多遠、爬多高</h2><svg class="elev" id="elev" role="img" aria-label="海拔變化圖"></svg>
        <dl class="book-stats"><div><dt>公里</dt><dd>${C.track.km.toFixed(1)}</dd></div><div><dt>累積爬升（公尺）</dt><dd>${Math.round(C.track.gain)}</dd></div><div><dt>最高（公尺）</dt><dd>${Math.round(C.track.max)}</dd></div></dl></section>` : ''}
      ${msgs.length ? `<section class="book-messages"><h2>大家留下的話</h2><ul class="messages">${msgs.map(m => `<li><p>${esc(m.text)}</p><small>${esc(m.name || '匿名')}</small></li>`).join('')}</ul></section>` : ''}
      <footer class="book-credits">${(M.credits || []).map(c => `<p>${esc(c.text)}</p>`).join('')}<p>${esc(g)} ${esc(issue)}・${esc(T.title)}</p></footer>
    </article>`;
  },

  cards() {
    const P = C.memories?.people || [];
    if (!P.length) return empty('回顧卡要等大家交照片和一句話。');
    return `<section class="cards"><h1>回顧卡</h1><p class="hint">點一張卡，可以存成明信片圖片。</p>
      ${C.memories.sample ? `<p class="sample-note">${esc(C.memories.sampleNote)}</p>` : ''}
      <ul class="people-cards">${P.map(p => `<li><a href="#card/${esc(p.id)}">${img(p.photo, '')}<strong>${esc(p.name)}</strong><span>${esc(p.line)}</span></a></li>`).join('')}</ul></section>`;
  },

  card(id) {
    const p = (C.memories?.people || []).find(x => x.id === id);
    if (!p) return empty('找不到這張卡。');
    setTimeout(() => drawPostcard(p), 0);
    return `<article class="card-detail"><h1>${esc(p.name)}</h1>
      <canvas class="postcard-canvas" id="postcard" width="1500" height="1050" role="img" aria-label="${esc(p.name)} 的明信片"></canvas>
      <p class="card-actions"><button class="button" id="pc-download" type="button">存成圖片</button>
      ${navigator.canShare ? '<button class="button secondary" id="pc-share" type="button">分享</button>' : ''}</p>
      <p class="hint">${esc(p.moment ? '印象最深：' + p.moment : '')}</p>
      <p><a href="#cards">回到回顧卡</a></p></article>`;
  },

  archive() {
    const A = C.archive;
    if (!A?.issues?.length) return empty('還沒有出遊紀錄。');
    return `<section class="archive"><h1>${esc(A.group)}</h1><p class="hint">全團 ${esc(C.trip.group?.size || '')} 人，每半年一次。</p>
      <ol class="issues">${A.issues.map(i => `<li><a href="${esc(safeUrl(i.url) || './')}">${i.cover ? `<img src="${esc(i.cover)}" alt="" loading="lazy">` : ''}
        <span class="issue-no">第${esc('一二三四五六七八九十'[i.issue - 1] || i.issue)}期</span><strong>${esc(i.place || i.title)}</strong>
        <span class="issue-date">${esc((i.dates?.[0] || '').slice(0, 7).replace('-', '.'))}</span></a></li>`).join('')}</ol></section>`;
  },

  map() {
    const pts = C.spots.filter(s => s.geo);
    if (!pts.length) return empty('景點座標還在準備中。');
    setTimeout(drawMap, 0);
    return `<section class="map"><h1>地圖</h1>
      <div id="map" class="map-box" role="img" aria-label="景點位置地圖"></div>
      <p class="hint">地圖底圖需要網路；沒訊號時用下面的清單。眠月線請用巡山員離線地圖。</p>
      <ul class="spots">${pts.map(s => `<li><a href="#spot/${esc(s.id)}"><strong>${esc(s.name)}</strong><span>${esc(AREAS[s.area] || '')}</span></a></li>`).join('')}</ul></section>`;
  },

  passport() {
    if (!C.stamps.length) return empty('護照印章還在準備中。');
    const got = store.get('stamps', {});
    const n = C.stamps.filter(s => got[s.id]).length;
    return `<section class="passport"><h1>電子護照</h1><p class="count">${n} / ${C.stamps.length}</p>
      <p class="hint">到過就自己按，不用定位。眠月線的章請在休息點或回到沼平後再按。</p>
      <ul class="stamps">${C.stamps.map(s => `<li class="stamp${got[s.id] ? ' got' : ''}">
        <button type="button" data-stamp="${esc(s.id)}" aria-pressed="${got[s.id] ? 'true' : 'false'}">
          <strong>${esc(s.name)}</strong><span>${esc(s.line)}</span>${got[s.id] ? `<time>${esc(fmtTime(got[s.id]))}</time>` : ''}
        </button><small>${esc(s.how)}</small></li>`).join('')}</ul></section>`;
  },

  memories() {
    const msgs = live?.messages || [];
    const M = C.memories;
    return `<section class="memories"><h1>回憶</h1>
      ${M ? `<ul class="menu"><li><a href="#book">紀念冊</a></li>${M.people?.length ? '<li><a href="#cards">回顧卡與明信片</a></li>' : ''}<li><a href="#archive">半年集歷次出遊</a></li></ul>` : ''}
      ${safeUrl(CFG.ALBUM_URL) ? `<p><a class="button" href="${esc(safeUrl(CFG.ALBUM_URL))}" target="_blank" rel="noopener">打開共用相簿</a></p>` : '<p class="hint">共用相簿連結還沒設定。</p>'}
      ${C.tasks.length ? `<h2>攝影任務</h2><p class="hint">不評分、不比賽，想拍再拍。</p><ul class="tasks">${C.tasks.map(t => `
        <li><strong>${esc(t.title)}</strong><span>${esc(t.prompt)}</span>${t.where ? `<small>${esc(t.where)}</small>` : ''}</li>`).join('')}</ul>` : ''}
      <h2>留一句話</h2>
      ${CFG.LIVE_URL ? `<form id="msg-form" class="msg-form">
        ${store.get('teamKey', '') ? '' : '<label for="msg-key">隊伍密碼</label><input id="msg-key" inputmode="numeric" autocomplete="off" required>'}
        <label for="msg-name">名字</label><input id="msg-name" maxlength="20" value="${esc(store.get('myName', ''))}" autocomplete="nickname">
        <label for="msg-text">想說的話</label><textarea id="msg-text" maxlength="300" rows="3" required></textarea>
        <button type="submit">送出</button><p id="msg-status" class="hint" aria-live="polite"></p></form>` : '<p class="hint">後台設定好後就能留言。</p>'}
      <ul class="messages">${msgs.map(m => `<li><p>${esc(m.text)}</p><small>${esc(m.name || '匿名')}・${esc(fmtTime(m.at))}</small></li>`).join('')}</ul>
    </section>`;
  },

  more() {
    return `<section class="more"><h1>更多</h1><ul class="menu">
      <li><a href="#safety">緊急資訊</a></li>
      <li><a href="#handbook">電子手冊</a></li>
      <li><a href="#checklist">準備檢核表</a></li>
      <li><a href="#team">分組與聯絡</a></li>
      <li>${link(CFG.BRIEFING_URL, '眠月線行前簡報')}</li>
      <li><a href="#audio">語音導覽</a></li>
      <li><a href="#map">地圖</a></li>
    </ul></section>`;
  },

  safety() {
    const s = C.safety;
    if (!s) return empty('緊急資訊還在準備中。撥打 119 或 112。');
    return `<section class="safety"><h1>緊急資訊</h1>
      <ul class="numbers">${(s.numbers || []).map(n => `<li><a href="tel:${esc(telNum(n.number))}"><strong>${esc(n.number)}</strong><span>${esc(n.label)}</span></a>${n.note ? `<small>${esc(n.note)}</small>` : ''}</li>`).join('')}</ul>
      ${s.rules?.length ? `<h2>規則</h2><ul>${s.rules.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
      ${s.places?.length ? `<h2>地點</h2><ul>${s.places.map(p => `<li><strong>${esc(p.name)}</strong> ${esc(p.note)}</li>`).join('')}</ul>` : ''}
      ${s.links?.length ? `<h2>連結</h2><ul>${s.links.map(l => `<li>${link(l.url, l.label)}</li>`).join('')}</ul>` : ''}
      ${sources(s.sources)}</section>`;
  },

  handbook() { return C.handbook ? `<article class="handbook">${md(C.handbook)}</article>` : empty('手冊還在準備中。'); },

  checklist() {
    if (!C.checklist.length) return empty('檢核表還在準備中。');
    const ok = store.get('checks', {});
    const all = C.checklist.flatMap(g => g.items), done = all.filter(i => ok[i.id]).length;
    return `<section class="checklist"><h1>準備檢核表</h1><p class="count">${done} / ${all.length}</p>
      ${C.checklist.map(g => `<h2>${esc(g.title)}</h2><ul>${g.items.map(i => `<li>
        <input type="checkbox" id="ck-${esc(i.id)}" data-check="${esc(i.id)}"${ok[i.id] ? ' checked' : ''}>
        <label for="ck-${esc(i.id)}">${esc(i.text)}${i.must ? '<em>必帶</em>' : ''}${i.why ? `<small>${esc(i.why)}</small>` : ''}</label></li>`).join('')}</ul>`).join('')}</section>`;
  },

  team() {
    const team = teamValid(), err = store.get('teamError', '');
    if (!CFG.LIVE_URL) return empty('後台設定好後才會有分組資料。');
    if (!team) return `<section class="team"><h1>分組與聯絡</h1><p class="hint">輸入 LINE 群組裡的隊伍密碼。</p>
      <form id="key-form"><label for="team-key">隊伍密碼</label><input id="team-key" inputmode="numeric" autocomplete="off" required>
      <button type="submit">確認</button>${err ? `<p class="hint">${esc(err)}</p>` : ''}</form></section>`;
    const cars = [...new Set(team.map(m => m.car))];
    return `<section class="team"><h1>分組與聯絡</h1>${cars.map(c => `<h2>${esc(c)}</h2><ul class="people">${team.filter(m => m.car === c).map(m => `
      <li><strong>${esc(m.name)}</strong>${m.role ? `<span>${esc(m.role)}</span>` : ''}${telNum(m.phone) ? `<a href="tel:${esc(telNum(m.phone))}">${esc(m.phone)}</a>` : ''}</li>`).join('')}</ul>`).join('')}
      <p class="hint">電話只存在這支手機到旅行結束後一天，之後自動清除。</p>
      <p><button type="button" id="team-forget" class="link">現在就從這支手機清除</button></p></section>`;
  },

  audio() {
    if (!C.tracks.length) return empty('語音導覽還在準備中。');
    return `<section class="audio"><h1>語音導覽</h1><p class="hint">走路時不要聽，休息時或前一晚聽。</p>${C.tracks.map(trackBlock).join('')}</section>`;
  }
};

function trackBlock(t) {
  return `<div class="track"><p class="track-title">${esc(t.title)}</p><p class="hint">${esc(t.minutes)} 分鐘・${esc(t.listenAt || '')}</p>
    ${/^[\w-]+\.mp3$/.test(t.file || '') ? `<audio controls preload="none" src="content/audio/${esc(t.file)}" data-track></audio>` : ''}
    <details><summary>看文字稿</summary><p>${esc(t.script)}</p></details></div>`;
}
function sources(list) {
  return list?.length ? `<details class="sources"><summary>資料來源</summary><ul>${list.map(s => `
    <li>${link(s.url, s.title || s.url)} ${esc(s.publisher || '')}${s.checked ? `（查核 ${esc(s.checked)}）` : ''}</li>`).join('')}</ul></details>` : '';
}
const MEM = 'content/memories/';
const okFile = f => /^[\w.-]+\.(jpe?g|png|webp)$/i.test(f || '');
const img = (f, alt) => okFile(f) ? `<img src="${MEM + esc(f)}" alt="${esc(alt || '')}" loading="lazy">` : '';
const fmtDay = d => { const x = d ? new Date(d + 'T00:00:00+08:00') : null; return x && !isNaN(x) ? `${x.getMonth() + 1}/${x.getDate()}` : ''; };
const fmtRange = ds => (ds || []).length ? ds[0].replaceAll('-', '.') + (ds.length > 1 ? '–' + ds.at(-1).slice(8) : '') : '';

/* ---------- 軌跡（content/track.gpx，有才顯示） ---------- */
function parseGpx(text) {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const pts = [...doc.getElementsByTagName('trkpt')].map(p => ({ lat: +p.getAttribute('lat'), lon: +p.getAttribute('lon'), ele: +(p.getElementsByTagName('ele')[0]?.textContent || NaN) }))
      .filter(p => isFinite(p.lat) && isFinite(p.lon));
    if (pts.length < 2) return null;
    const R = 6371, rad = Math.PI / 180;
    let km = 0, gain = 0, base = pts[0].ele;
    const prof = [{ d: 0, e: pts[0].ele }];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
      km += 2 * R * Math.asin(Math.sqrt(h));
      if (isFinite(b.ele)) {
        if (b.ele - base > 3) { gain += b.ele - base; base = b.ele; }   // 小於 3 公尺的起伏當雜訊
        else if (b.ele < base) base = b.ele;
        prof.push({ d: km, e: b.ele });
      }
    }
    const es = prof.map(p => p.e).filter(isFinite);
    return es.length ? { km, gain, max: Math.max(...es), min: Math.min(...es), prof } : null;
  } catch { return null; }
}
let elevObs = null;
function drawElev() {
  const svg = document.getElementById('elev');
  if (!svg || !C.track) return;
  const draw = () => {
    const w = svg.clientWidth || 340, h = 180, pad = 28, t = C.track, P = t.prof.filter(p => isFinite(p.e));
    const span = Math.max(t.max - t.min, 50);
    const x = d => pad + (d / t.km) * (w - pad - 8), y = e => 8 + (1 - (e - t.min) / span) * (h - pad - 8);
    const line = P.map((p, i) => (i ? 'L' : 'M') + x(p.d).toFixed(1) + ' ' + y(p.e).toFixed(1)).join('');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('height', h);
    svg.innerHTML = `<path class="elev-area" d="${line}L${x(t.km)} ${h - pad}L${x(0)} ${h - pad}Z"/><path class="elev-line" d="${line}" fill="none"/>
      <text class="elev-axis" x="${pad}" y="${h - 8}">0</text><text class="elev-axis" x="${w - 8}" y="${h - 8}" text-anchor="end">${t.km.toFixed(1)} 公里</text>
      <text class="elev-axis" x="4" y="16">${Math.round(t.max)} m</text>`;
  };
  draw();
  elevObs?.disconnect(); elevObs = new ResizeObserver(draw); elevObs.observe(svg);
}

/* ---------- 明信片（canvas 1500×1050） ---------- */
const loadImg = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
function wrap(ctx, text, x, y, maxW, lh, maxLines) {
  let line = '', n = 0;
  for (const ch of [...String(text || '')]) {
    if (ch === '\n') { if (++n === maxLines) return y; ctx.fillText(line, x, y); y += lh; line = ''; continue; }
    if (ctx.measureText(line + ch).width > maxW && line) {
      if (++n === maxLines) { ctx.fillText(line.slice(0, -1) + '…', x, y); return y + lh; }
      ctx.fillText(line, x, y); y += lh; line = ch;
    } else line += ch;
  }
  if (line) { ctx.fillText(line, x, y); y += lh; }
  return y;
}
const PC = { paper: '#F2F2EE', blank: '#E7E8E1', ink: '#1A211D', muted: '#4E5851', green: '#1F3B2D', brown: '#6F523B', red: '#9E1D23', rule: '#C6CCC3', strong: '#2A3B31',
  serif: '"Noto Serif TC", "Songti TC", "PMingLiU", Georgia, serif', mono: '"IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace' };
const issueName = n => n ? `第${'一二三四五六七八九十'[n - 1] || n}期` : '';
// 版面照 設計/明信片規格.md（Antigravity）
async function drawPostcard(p) {
  const cv = document.getElementById('postcard');
  if (!cv) return;
  const ctx = cv.getContext('2d'), W = 1500, H = 1050, T = C.trip, M = C.memories || {};
  try { await Promise.all([document.fonts.load(`700 40px ${PC.serif}`), document.fonts.load(`500 18px ${PC.mono}`)]); await document.fonts.ready; } catch {}
  const g = T.group?.name || '', iss = issueName(T.issue), ym = (T.dates?.[0] || '').slice(0, 7).replace('-', '.');
  const line = (x1, y1, x2, y2, c, w) => { ctx.strokeStyle = c; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
  const text = (t, x, y, font, color, align = 'left', base = 'alphabetic') => { ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = base; ctx.fillText(t, x, y); };
  ctx.fillStyle = PC.paper; ctx.fillRect(0, 0, W, H);
  // 左：照片 876×864
  const BX = 54, BY = 54, BW = 876, BH = 864;
  ctx.fillStyle = PC.blank; ctx.fillRect(BX, BY, BW, BH);
  let drawn = false;
  if (okFile(p.photo)) {
    try {
      const im = await loadImg(MEM + p.photo);
      const sc = Math.max(BW / im.width, BH / im.height), sw = BW / sc, sh = BH / sc;
      const sx = (im.width - sw) / 2, sy = (im.height - sh) * (im.height / im.width > BH / BW ? 0.35 : 0.5);
      ctx.drawImage(im, sx, sy, sw, sh, BX, BY, BW, BH); drawn = true;
    } catch {}
  }
  if (!drawn) text('照片準備中', BX + BW / 2, BY + BH / 2, `400 22px ${PC.serif}`, PC.muted, 'center', 'middle');
  const cr = (M.credits || []).find(c => c.file === p.photo);
  if (drawn && cr) { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 4; text(cr.text, BX + 16, BY + BH - 16, `400 15px ${PC.mono}`, 'rgba(255,255,255,.9)'); ctx.shadowBlur = 0; ctx.shadowColor = 'transparent'; }
  ctx.strokeStyle = PC.rule; ctx.lineWidth = 1; ctx.strokeRect(54.5, 54.5, 875, 863);
  text(T.title || '', 54, 968, `700 26px ${PC.serif}`, PC.ink);
  ctx.font = `400 17px ${PC.serif}`;
  if (M.route && ctx.measureText(M.route).width <= 420) text(M.route, 930, 968, `400 17px ${PC.serif}`, PC.muted, 'right');
  line(966, 54, 966, 996, PC.rule, 1.5);
  // 右上：團名、期數、日期＋郵戳
  const X = 1002, RW = 444;
  text(g, X, 114, `700 26px ${PC.serif}`, PC.green);
  text(iss, X, 152, `600 20px ${PC.serif}`, PC.brown);
  text(fmtRange(T.dates), X, 190, `500 18px ${PC.mono}`, PC.muted);
  ctx.save(); ctx.translate(1346, 164); ctx.rotate(-7 * Math.PI / 180);
  ctx.fillStyle = 'rgba(158,29,35,0.045)'; ctx.beginPath(); ctx.arc(0, 0, 92, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = PC.red; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, 92, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = 'rgba(158,29,35,0.8)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(0, 0, 80, 0, Math.PI * 2); ctx.stroke();
  text(g, 0, -42, `600 18px ${PC.serif}`, PC.red, 'center', 'middle');
  text(M.place || '', 0, -2, `700 28px ${PC.serif}`, PC.red, 'center', 'middle');
  line(-54, 22, 54, 22, PC.red, 1.5); line(-54, 48, 54, 48, PC.red, 1.5);
  text(ym, 0, 35, `600 16px ${PC.mono}`, PC.red, 'center', 'middle');
  ctx.globalAlpha = 0.88; text(iss, 0, 63, `600 13px ${PC.serif}`, PC.red, 'center', 'middle'); ctx.globalAlpha = 1;
  ctx.restore();
  line(X, 282, X + RW, 282, PC.strong, 1.5);
  // 名字、一句話
  let size = 52; ctx.font = `700 ${size}px ${PC.serif}`;
  for (const s2 of [42, 34]) if (ctx.measureText(p.name || '').width > RW) { size = s2; ctx.font = `700 ${size}px ${PC.serif}`; }
  text(p.name || '', X, 362, `700 ${size}px ${PC.serif}`, PC.ink);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.font = `600 28px ${PC.serif}`; ctx.fillStyle = PC.green; wrap(ctx, p.line, X, 434, RW, 50, 4);
  if (p.moment) {
    ctx.setLineDash([5, 5]); line(X, 646, X + RW, 646, PC.rule, 1); ctx.setLineDash([]);
    text('印象最深的一刻', X, 692, `600 18px ${PC.serif}`, PC.brown);
    ctx.font = `400 22px ${PC.serif}`; ctx.fillStyle = PC.ink; wrap(ctx, p.moment, X, 738, RW, 38, 5);
  }
  line(X, 932, X + RW, 932, PC.rule, 1);
  text(`${g}・${iss}`, X, 968, `500 17px ${PC.serif}`, PC.muted);
  text(ym, X + RW, 968, `500 17px ${PC.mono}`, PC.muted, 'right');
}
function postcardBlob() { return new Promise(r => document.getElementById('postcard')?.toBlob(r, 'image/jpeg', 0.9)); }

const gmap = g => `https://www.google.com/maps/search/?api=1&query=${Number(g.lat)},${Number(g.lng)}`;
const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/';
let leafletLoading = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  return leafletLoading ||= new Promise((ok, no) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = LEAFLET + 'leaflet.css'; document.head.append(css);
    const js = document.createElement('script'); js.src = LEAFLET + 'leaflet.js'; js.onload = ok; js.onerror = () => { leafletLoading = null; no(); };
    document.head.append(js);
  });
}
async function drawMap() {
  const box = document.getElementById('map');
  if (!box) return;
  try { await loadLeaflet(); } catch { box.textContent = '沒有網路，地圖載不出來。'; return; }
  if (!document.body.contains(box) || box._map) return;
  const pts = C.spots.filter(s => s.geo);
  const ink = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#A31F24';
  const map = L.map(box, { scrollWheelZoom: false });
  box._map = map;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap 貢獻者' }).addTo(map);
  const layer = L.featureGroup(pts.map(s => L.circleMarker([s.geo.lat, s.geo.lng], { radius: 7, color: ink, weight: 2, fillColor: ink, fillOpacity: .85 })
    .bindPopup(() => { const a = document.createElement('a'); a.href = '#spot/' + s.id; a.textContent = s.name; return a; }))).addTo(map);
  map.fitBounds(layer.getBounds(), { padding: [24, 24] });
}
const empty = t => `<section class="empty"><p>${esc(t)}</p></section>`;
function fmtTime(v) {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d)) return String(v);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function md(src) {
  const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  let out = '', list = null;
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const line of src.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^(#{1,4})\s+(.*)/))) { close(); const n = Math.min(m[1].length + 0, 3); out += `<h${n}>${inline(m[2])}</h${n}>`; }
    else if ((m = line.match(/^\s*[-*]\s+(.*)/))) { if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = line.match(/^\s*\d+\.\s+(.*)/))) { if (list !== 'ol') { close(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; }
    else if (!line.trim()) close();
    else { close(); out += `<p>${inline(line)}</p>`; }
  }
  close();
  return out;
}

/* ---------- 路由 ---------- */
function route() {
  const h = location.hash.slice(1);
  if (!h) return mode() === '旅遊後' ? [C.memories ? 'book' : 'memories'] : ['today'];
  return h.split('/');
}
// 背景更新時，不需要即時資料的頁面不重畫（地圖、景點、手冊不會被打斷）
const STATIC = ['card', 'cards', 'archive', 'map', 'spot', 'explore', 'handbook', 'audio', 'checklist', 'passport', 'safety', 'more'];
function render(fromPull) {
  const [name, arg] = route();
  if (fromPull && STATIC.includes(name)) return;
  const fn = views[name] || views.today;
  const view = $('#view');
  // 正在打字時不要重畫，避免吃掉輸入
  if (view.contains(document.activeElement) && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  view.innerHTML = fn(arg);
  const tab = { book: 'memories', cards: 'memories', card: 'memories', archive: 'memories', spot: 'explore', map: 'explore', safety: 'more', handbook: 'more', checklist: 'more', team: 'more', audio: 'more' }[name] || name;
  document.querySelectorAll('.tabs a').forEach(a => a.toggleAttribute('aria-current', a.dataset.tab === tab));
}

/* ---------- 互動 ---------- */
document.addEventListener('click', e => {
  const st = e.target.closest('[data-stamp]');
  if (st) {
    const got = store.get('stamps', {}), id = st.dataset.stamp;
    if (got[id]) { if (!confirm('要取消這個章嗎？')) return; delete got[id]; }
    else got[id] = new Date().toISOString();
    store.set('stamps', got); render();
  }
  if (e.target.id === 'pc-download' || e.target.id === 'pc-share') {
    const name = (C.memories?.people || []).find(x => '#card/' + x.id === location.hash)?.name || 'postcard';
    postcardBlob().then(async blob => {
      if (!blob) return;
      const file = new File([blob], `${C.trip.group?.name || ''}-${issueName(C.trip.issue)}-${name.replace(/[\\/:*?"<>|]/g, '')}.jpg`, { type: 'image/jpeg' });
      if (e.target.id === 'pc-share' && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch {} return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
  }
  if (e.target.id === 'team-forget') { teamGen++; store.del('team', 'teamKey', 'teamError'); render(); }
});
document.addEventListener('change', e => {
  const id = e.target.dataset?.check;
  if (id) { const ok = store.get('checks', {}); ok[id] = e.target.checked; store.set('checks', ok); e.target.blur(); render(); }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'key-form') {
    const key = $('#team-key').value.trim();
    document.activeElement.blur();
    await fetchTeam(key);
  }
  if (e.target.id === 'msg-form') {
    const name = $('#msg-name').value.trim(), text = $('#msg-text').value.trim(), status = $('#msg-status');
    const key = $('#msg-key')?.value.trim() || store.get('teamKey', '');
    const btn = e.target.querySelector('button[type=submit]');
    if (!text || btn.disabled) return;
    store.set('myName', name);
    status.textContent = '送出中'; btn.disabled = true;
    try {
      const j = await post({ type: 'message', key, name, text });
      if (!j.ok) { status.textContent = j.error || '沒送出去'; if (j.error === '密碼不對') store.del('teamKey'); return; }
      store.set('teamKey', key);
      $('#msg-text').value = ''; status.textContent = '送出了';
      document.activeElement.blur();
      pull(true);
    } catch { status.textContent = '沒送出去，可能沒有訊號，等一下再試'; }
    finally { btn.disabled = false; }
  }
});
addEventListener('hashchange', () => { render(); scrollTo(0, 0); });
addEventListener('online', () => pull(true));
addEventListener('offline', showSync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(true); });

/* ---------- 開始 ---------- */
(async () => {
  await loadContent();
  if (tripOver()) store.del('team', 'teamKey', 'teamError');   // 旅行結束，清掉電話與密碼
  const g = C.trip.group?.name;
  if (g) { $('#brand').textContent = g; document.title = g + '｜' + (C.trip.title || ''); }
  showSync();
  render();
  pull();
  setInterval(() => { if (!document.hidden) pull(); }, (CFG.POLL_SECONDS || 20) * 1000);
  setInterval(showSync, 30000);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
