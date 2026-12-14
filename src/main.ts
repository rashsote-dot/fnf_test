// Controlador de la aplicación: catálogo, pantalla de mod, ajustes y ciclo de vida del juego.
import { AudioEngine } from './audio/audio';
import { likeButton, likeCounts, renderOnlinePlayer, renderPlayers } from './ui/players-view';
import { isLiked, publishProfile, toggleLike } from './social/social';
import { current as currentProfile } from './profile/store';
import { Diag } from './core/diagnostics';
import { Engine } from './core/engine';
import { DEFAULT_SETTINGS, keyLabel, saveSettings, settings, type Settings } from './core/settings';
import type { CatalogEntry } from './core/types';
import { PlayState, type PlayResult } from './gameplay/play-state';
import { loadShared } from './gameplay/shared';
import { BASE_URL, coverUrl, deleteLocalMod, loadCatalog, openMod, type ModRuntime } from './mod-loader/mod-manager';
import { idbGet, idbSet } from './storage/idb';
import { cacheModOffline, clearModCache, registerSW, storageInfo } from './storage/offline';
import { modInfos } from './mod-loader/mod-manager';
import { createProfile, current, onProfileChange, recordPlay, switchProfile, updateProfile } from './profile/store';
import { levelOf, xpOf } from './profile/achievements';
import { avatarEl, renderPodium, renderProfile } from './ui/profile-view';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const h = (tag: string, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
};

const SVGNS = 'http://www.w3.org/2000/svg';
function icon(name: string) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'ic');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

let catalog: CatalogEntry[] = [];
let category = '';
let engine: Engine | null = null;
let audio: AudioEngine | null = null;
let play: PlayState | null = null;
let mod: ModRuntime | null = null;
let selSong = '';
let busy = false;
let diagTimer = 0;
let timelineTimer = 0;

function formatSongTime(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
function stopTimeline() {
  if (timelineTimer) window.clearInterval(timelineTimer);
  timelineTimer = 0;
  const wrap = $('song-timeline');
  if (wrap) wrap.hidden = true;
}
function startTimeline() {
  const wrap = $('song-timeline');
  const seek = $<HTMLInputElement>('song-seek');
  const current = $('song-current');
  const total = $('song-total');
  if (!play || !wrap || !seek) return;
  seek.max = String(Math.max(1, Math.floor(play.songLength)));
  seek.value = '0'; current.textContent = '0:00'; total.textContent = formatSongTime(play.songLength);
  wrap.hidden = false;
  seek.oninput = () => { current.textContent = formatSongTime(Number(seek.value)); };
  seek.onchange = async () => {
    if (!play || play.ended) return;
    try {
      await play.seekTo(Number(seek.value));
      overlay(null);
      engine?.start(play);
      toast('Canción adelantada. Los logros y récords quedan desactivados en esta partida.', 6000);
    } catch (e) { toast('No se pudo cambiar la posición: ' + (e as Error).message); }
  };
  if (timelineTimer) window.clearInterval(timelineTimer);
  timelineTimer = window.setInterval(() => {
    if (!play || play.ended) return;
    const now = Math.max(0, Math.min(play.songLength, play.songT));
    if (document.activeElement !== seek) seek.value = String(Math.floor(now));
    current.textContent = formatSongTime(now);
  }, 100);
}

// ------------------------------------------------------------------ utilidades
function fmtSize(b: number) {
  if (!b) return '—';
  return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
}
const COMPAT_LABEL = { full: 'Compatible', partial: 'Parcial', 'songs-only': 'Solo canciones' } as const;
const FORMAT_LABEL = { fnfweb: 'Funkade', psych: 'Psych Engine', vslice: 'V-Slice' } as const;

function toast(msg: string, ms = 4000) {
  const t = $('toast');
  t.textContent = msg;
  clearTimeout((t as any)._t);
  (t as any)._t = setTimeout(() => (t.textContent = ''), ms);
}

function overlay(html: Node | null) {
  const o = $('overlay');
  if (!html) { o.hidden = true; return; }
  const card = $('overlay-card');
  card.replaceChildren(html);
  o.hidden = false;
}

function frag(...kids: (Node | string)[]) { const f = document.createDocumentFragment(); f.append(...kids); return f; }

function btn(label: string, onClick: () => void, cls = '') {
  const b = h('button', { type: 'button', class: cls }, label) as HTMLButtonElement;
  b.addEventListener('click', onClick);
  return b;
}

// ------------------------------------------------------------------ catálogo
async function initCatalog() {
  catalog = await loadCatalog();
  const cats = [...new Set(catalog.map((c) => c.category))].sort((a, b) => a.localeCompare(b, 'es'));
  if (category && !cats.includes(category)) category = '';
  const chips = $('chips');
  const mk = (label: string, value: string) => {
    const b = btn(label, () => { category = value; syncChips(); renderCatalog(); }, 'chip');
    b.setAttribute('role', 'tab');
    b.dataset.cat = value;
    return b;
  };
  chips.replaceChildren(mk('Todos', ''), ...cats.map((c) => mk(c, c)));
  syncChips();
  $('stat-mods').textContent = String(catalog.length);
  $('stat-songs').textContent = String(catalog.reduce((n, c) => n + c.songCount, 0));
  renderHero();
  renderCatalog();
}

function syncChips() {
  document.querySelectorAll<HTMLButtonElement>('#chips .chip').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.cat === category)));
}

function renderHero() {
  const f = [...catalog].sort((a, b) => b.popularity - a.popularity)[0];
  if (!f) return;
  const url = coverUrl(f);
  $('hero-eyebrow').textContent = '★ Mod destacado';
  $('hero-title').textContent = f.name;
  $('hero-desc').textContent = f.description;
  $('hero-meta').replaceChildren(
    h('span', { class: 'badge ' + f.compatibility }, COMPAT_LABEL[f.compatibility]),
    h('span', { class: 'badge' }, FORMAT_LABEL[f.format]),
    h('span', { class: 'badge' }, `${f.songCount} canciones`),
    h('span', { class: 'badge' }, fmtSize(f.sizeBytes)));
  ($('hero-play') as HTMLAnchorElement).href = '#/mod/' + encodeURIComponent(f.id);
  const img = $<HTMLImageElement>('hero-img');
  if (url) { img.src = url; img.hidden = false; $('hero-bg').style.backgroundImage = `url("${url}")`; }
}

function renderCatalog() {
  const q = $<HTMLInputElement>('search').value.trim().toLowerCase();
  const sort = $<HTMLSelectElement>('sort').value;
  let list = catalog.filter((c) => (!category || c.category === category) && (!q || (c.name + ' ' + c.description + ' ' + c.category + ' ' + (c.author ?? '')).toLowerCase().includes(q)));
  list = list.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'es') : sort === 'size' ? a.sizeBytes - b.sizeBytes : b.popularity - a.popularity);
  $('catalog-status').textContent = catalog.length ? (list.length ? '' : 'Ningún mod coincide con la búsqueda.') : 'No hay mods en el catálogo.';
  $('grid').replaceChildren(...list.map(card));
}

function card(c: CatalogEntry) {
  const go = () => (location.hash = '#/mod/' + encodeURIComponent(c.id));
  const cover = h('div', { class: 'cover' });
  const url = coverUrl(c);
  if (url) cover.append(h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' }));
  else cover.append(h('div', { class: 'ph' }, c.name.slice(0, 2).toUpperCase()));
  cover.append(h('div', { class: 'play-over' }, h('span', {}, icon('play'))), h('span', { class: 'tag' }, c.category));
  cover.addEventListener('click', go);
  const playBtn = btn('Jugar', go, 'primary');
  playBtn.prepend(icon('play'));
  const actions = h('div', { class: 'actions' }, playBtn);
  if (c.local) {
    const del = btn('Eliminar', async () => {
      if (!confirm(`¿Eliminar "${c.name}" de este navegador?`)) return;
      await deleteLocalMod(c.id); await initCatalog();
    }, 'ghost');
    actions.append(del);
  } else {
    const off = btn('', async () => {
      try {
        toast(`Guardando ${c.name} para jugar sin conexión…`, 60000);
        const m = await openMod(c);
        const n = await cacheModOffline(new URL(c.path.replace(/\/?$/, '/'), BASE_URL).href, m.manifest.files ?? [], (p) => toast(`Guardando ${c.name}: ${Math.round(p * 100)}%`, 60000));
        toast(`${c.name} disponible sin conexión (${n} archivos).`);
      } catch (e) { toast('No se pudo guardar: ' + (e as Error).message); }
    }, 'ghost icon-only');
    off.append(icon('disk'));
    off.title = 'Guardar para jugar sin conexión';
    off.setAttribute('aria-label', off.title);
    actions.append(off);
  }
  const meta = h('div', { class: 'meta' },
    h('span', {}, icon('music'), `${c.songCount} canc.`),
    h('span', {}, icon('disk'), fmtSize(c.sizeBytes)),
    h('span', {}, FORMAT_LABEL[c.format]));
  return h('article', { class: 'card' }, cover, h('div', { class: 'body' },
    h('h3', {}, c.name),
    ...(c.author ? [h('p', { class: 'author', title: c.author }, c.author)] : []),
    h('p', { class: 'desc' }, c.description),
    h('div', { class: 'badges' }, h('span', { class: 'badge ' + c.compatibility, title: 'Compatibilidad' }, COMPAT_LABEL[c.compatibility])),
    meta,
    actions));
}

// ------------------------------------------------------------------ pantalla de mod
async function showMod(id: string) {
  const entry = catalog.find((c) => c.id === id);
  if (!entry) { $('mod-title').textContent = 'Mod no encontrado'; return; }
  await stopGame();
  overlay(frag(h('h2', {}, 'Cargando mod…'), h('div', { class: 'progress' }, h('div', { style: 'width:30%' }))));
  mod = null;
  try { mod = await openMod(entry); }
  catch (e) { overlay(frag(h('h2', {}, 'Error'), h('p', {}, (e as Error).message))); return; }
  const m = mod.manifest;
  $('mod-title').textContent = m.name;
  $('mod-author').textContent = m.author ? m.author : '';
  $('mod-desc').textContent = m.description ?? '';
  const url = coverUrl(entry);
  const cov = $<HTMLImageElement>('mod-cover');
  cov.hidden = !url; if (url) cov.src = url;
  $('mod-hero-bg').style.backgroundImage = url ? `url("${url}")` : '';
  const compat = $('mod-compat');
  compat.replaceChildren(
    h('span', { class: 'badge ' + (m.compatibility ?? 'partial') }, COMPAT_LABEL[m.compatibility ?? 'partial']),
    h('span', { class: 'badge' }, FORMAT_LABEL[m.format]),
    h('span', { class: 'badge' }, `${m.songs.length} canciones`),
    ...(m.sizeBytes ? [h('span', { class: 'badge' }, fmtSize(m.sizeBytes))] : []));
  const notes = $('mod-notes');
  notes.replaceChildren();
  if (m.compatNotes?.length) notes.append(h('b', {}, 'Notas de compatibilidad'), h('ul', {}, ...m.compatNotes.map((n) => h('li', {}, n))));
  if (m.license) notes.append(h('p', { class: 'small' }, 'Licencia: ' + m.license));
  selSong = '';
  await renderSongs();
  if (m.songs.length) selectSong(m.songs[0].id);
  overlay(frag(h('h2', {}, m.name), h('p', { class: 'muted' }, 'Elige canción y dificultad, y pulsa «Jugar».'), btn('▶ Jugar', startGame, 'primary big')));
}

async function renderSongs() {
  if (!mod) return;
  const ul = $('song-list');
  const mid = mod.manifest.id;
  const keys = mod.manifest.songs.map((s) => `${mid}/${s.id}`);
  const [counts, me] = await Promise.all([likeCounts(keys), currentProfile()]);
  const mine = new Set(me.likes ?? []);
  const items = await Promise.all(mod.manifest.songs.map(async (s, i) => {
    const best = await bestScore(s.id);
    const b = btn('', () => selectSong(s.id));
    b.dataset.song = s.id;
    b.append(
      h('span', { class: 's-name' }, h('span', { class: 'num' }, String(i + 1)), h('span', {}, s.name)),
      h('span', { class: 's-meta' }, s.bpm ? `${s.bpm} BPM` : '', best ? h('span', { class: 'best' }, `★ ${best.toLocaleString('es')}`) : ''));
    if (s.id === selSong) b.classList.add('sel');
    const key = `${mid}/${s.id}`;
    return h('li', {}, b, likeButton(key, mine.has(key), counts.get(key) ?? 0, () => toggleLike(key)));
  }));
  ul.replaceChildren(...items);
}

function selectSong(id: string) {
  if (!mod) return;
  selSong = id;
  document.querySelectorAll<HTMLButtonElement>('#song-list button').forEach((b) => b.classList.toggle('sel', b.dataset.song === id));
  const s = mod.manifest.songs.find((x) => x.id === id)!;
  const diff = $<HTMLSelectElement>('diff');
  const prev = diff.value;
  diff.replaceChildren(...s.difficulties.map((d) => h('option', { value: d }, d[0].toUpperCase() + d.slice(1))));
  diff.value = s.difficulties.includes(prev) ? prev : s.difficulties.includes('normal') ? 'normal' : s.difficulties[0];
  const LABEL: Record<string, string> = { easy: 'Fácil', normal: 'Normal', hard: 'Difícil' };
  const seg = $('diff-seg');
  const sync = () => seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.d === diff.value)));
  seg.replaceChildren(...s.difficulties.map((d) => {
    const b = btn(LABEL[d] ?? d[0].toUpperCase() + d.slice(1), () => { diff.value = d; sync(); });
    b.dataset.d = d; b.setAttribute('role', 'radio');
    return b;
  }));
  sync();
  $<HTMLButtonElement>('btn-play').disabled = false;
}

async function bestScore(song: string): Promise<number> {
  if (!mod) return 0;
  try {
    const d = await current();
    const pre = `${mod.manifest.id}/${song}/`;
    return Math.max(0, ...Object.entries(d.stats.bests).filter(([k]) => k.startsWith(pre)).map(([, b]) => b.score));
  } catch { return 0; }
}

let playStarted = 0;
async function savePlay(r: PlayResult | null, cleared: boolean) {
  if (!mod || !play) return { fresh: [], record: false };
  if (!play.rankedEligible) return { fresh: [], record: false }; // buscar invalida logros, XP y récords
  const bot = r ? r.bot : settings.botplay;
  if (bot) return { fresh: [], record: false }; // las partidas con bot no cuentan
  const song = mod.manifest.songs.find((x) => x.id === selSong);
  const t = r?.tally ?? play.tally;
  const res = await recordPlay({
    modId: mod.manifest.id, modName: mod.manifest.name, songId: selSong, songName: song?.name ?? selSong, diff: play.diff,
    score: t.score, accuracy: r?.accuracy ?? 0, grade: r?.grade ?? 'F', sick: t.sick, good: t.good, bad: t.bad, shit: t.shit, miss: t.miss, maxCombo: t.maxCombo,
    cleared, date: Date.now(), durationMs: Math.max(0, performance.now() - playStarted),
  }, await modInfos(catalog));
  void renderProfileChip();
  void publishProfile();
  return res;
}

async function renderProfileChip() {
  const d = await current();
  const lv = levelOf(xpOf(d.stats)).level;
  $('profile-chip').replaceChildren(avatarEl(d.profile, 30), h('span', { class: 'pc-name' }, d.profile.name), h('span', { class: 'pc-lv' }, String(lv)));
}

// ------------------------------------------------------------------ juego
function ensureEngine() {
  if (!engine) {
    engine = new Engine($<HTMLCanvasElement>('game'));
    engine.onAutoQuality = (s) => toast(`Calidad ajustada automáticamente (resolución ${Math.round(s * 100)}%)`);
  }
  if (!audio) audio = new AudioEngine();
  audio.setVolumes(settings.masterVol, settings.musicVol, settings.sfxVol);
}

async function startGame() {
  if (!mod || !selSong || busy) return;
  busy = true;
  try {
    ensureEngine();
    await audio!.unlock(); // requiere el clic del usuario (política de autoplay)
    await stopGame();
    const diff = $<HTMLSelectElement>('diff').value;
    const bar = h('div');
    const label = h('p', { class: 'muted small' }, 'Preparando…');
    overlay(frag(h('h2', {}, 'Cargando canción…'), h('div', { class: 'progress' }, bar), label));
    const shared = await loadShared(engine!.renderer);
    const p = new PlayState(audio!, engine!.renderer, mod, selSong, diff, shared, {
      onHud: (t) => ($('hud-score').textContent = t),
      // los scripts del mod pueden ocultar el marcador (scoreTxt) o todo el HUD (camHUD)
      onHudVisible: (v, a) => { const el = $('hud-score'); el.style.visibility = v && a > 0.01 ? '' : 'hidden'; el.style.opacity = String(Math.max(0, Math.min(1, a))); },
      onEnd: (r) => showResults(r),
      onGameOver: () => showGameOver(),
      onPauseRequest: () => togglePause(),
    });
    play = p;
    const warnings = await p.load((v, l) => { bar.style.width = Math.round(v * 100) + '%'; label.textContent = l; });
    if (play !== p) return;
    const hud = $('hud-score');
    hud.hidden = false;
    hud.style.visibility = ''; hud.style.opacity = '';
    p.markHud();
    hud.classList.toggle('down', settings.downscroll);
    overlay(null);
    if (warnings.length) toast(`⚠ ${warnings.length} aviso(s) de compatibilidad: ${warnings[0]}`, 8000);
    p.start();
    playStarted = performance.now();
    engine!.start(p);
    startTimeline();
    setControls(true);
    startDiag();
    ($('game-frame') as HTMLElement).focus?.();
  } catch (e) {
    console.error(e);
    overlay(frag(h('h2', {}, 'No se pudo cargar la canción'), h('p', {}, (e as Error).message), btn('Volver', () => overlay(null))));
    await stopGame();
  } finally {
    busy = false;
  }
}

async function stopGame() {
  stopDiag();
  stopTimeline();
  if (play) { play.dispose(); play = null; }
  engine?.stop();
  if (engine) { engine.scene = null; engine.renderer.begin('#000'); engine.renderer.end(); }
  $('hud-score').hidden = true;
  setControls(false);
}

function setControls(on: boolean) {
  $<HTMLButtonElement>('btn-pause').disabled = !on;
  $<HTMLButtonElement>('btn-restart').disabled = !on;
}

async function togglePause() {
  if (!play || play.ended) return;
  if (play.paused) { overlay(null); await play.resume(); engine?.start(play); return; }
  await play.pause();
  engine?.stop();
  overlay(frag(h('h2', {}, 'Pausa'), h('div', { class: 'btns' },
    btn('▶ Continuar', togglePause, 'primary'),
    btn('↻ Reiniciar', () => { overlay(null); play?.restart(); engine?.start(play!); }),
    btn('⚙ Ajustes', () => openSettings()),
    btn('← Elegir otra canción', () => { void stopGame().then(() => overlay(frag(h('h2', {}, mod?.manifest.name ?? ''), btn('▶ Jugar', startGame, 'primary big')))); }),
    btn('⌂ Volver al catálogo', () => (location.hash = '#/')))));
}

async function resultLike(): Promise<HTMLElement> {
  const key = `${mod?.manifest.id}/${selSong}`;
  const counts = await likeCounts([key]);
  return likeButton(key, await isLiked(key), counts.get(key) ?? 0, async () => { const v = await toggleLike(key); void renderSongs(); return v; });
}

async function showResults(r: PlayResult) {
  engine?.stop();
  stopTimeline();
  setControls(false);
  const { fresh, record } = await savePlay(r, true);
  if (mod) void renderSongs();
  const t = r.tally;
  overlay(frag(
    h('h2', {}, `${r.songName} · ${r.diff}`),
    h('div', { class: 'grade' }, r.grade),
    h('p', {}, `Puntos: ${t.score.toLocaleString('es')}${record ? ' · ¡Nuevo récord!' : ''}${r.bot ? ' (bot)' : ''}`),
    h('div', { class: 'results' },
      ...([['¡Sick!', t.sick], ['Bien', t.good], ['Mal', t.bad], ['Pésimo', t.shit], ['Fallos', t.miss], ['Combo máx.', t.maxCombo]] as [string, number][]).map(([k, v]) => h('div', {}, h('b', {}, String(v)), k))),
    h('p', { class: 'muted' }, `Precisión: ${r.accuracy.toFixed(2)}%`),
    await resultLike(),
    ...(fresh.length ? [h('p', { class: 'new-achs-title' }, `${fresh.length} logro${fresh.length > 1 ? 's' : ''} desbloqueado${fresh.length > 1 ? 's' : ''}`), h('div', { class: 'new-achs', tabindex: '0' }, ...fresh.map((a) => h('div', { class: 'new-ach ' + a.tier }, h('span', {}, a.icon), h('div', {}, h('small', {}, 'Logro desbloqueado'), h('b', {}, a.name)))))] : []),
    ...(r.bot ? [h('p', { class: 'muted small' }, 'Las partidas con bot no cuentan para el perfil.')] : []),
    ...(play && !play.rankedEligible ? [h('p', { class: 'muted small' }, 'Esta partida no otorga logros, experiencia ni récords porque se modificó la posición de la canción.')] : []),
    h('div', { class: 'btns' }, btn('↻ Jugar otra vez', startGame, 'primary'), btn('Elegir otra canción', () => { void stopGame(); overlay(frag(h('h2', {}, 'Elige una canción'), btn('▶ Jugar', startGame, 'primary big'))); }))));
  (window as any).__funkadeLastPlayInfo = play?.debugInfo() ?? null;
  (window as any).__funkadeLastResult = r;
}

function showGameOver() {
  stopTimeline();
  void savePlay(null, false);
  engine?.stop();
  setControls(false);
  overlay(frag(h('h2', {}, 'Game Over'), h('p', { class: 'muted' }, 'Te quedaste sin vida.'), h('div', { class: 'btns' },
    btn('↻ Reintentar', () => { overlay(null); play?.restart(); engine?.start(play!); setControls(true); }, 'primary'),
    btn('Elegir otra canción', () => { void stopGame(); overlay(frag(h('h2', {}, 'Elige una canción'), btn('▶ Jugar', startGame, 'primary big'))); }))));
}

// ------------------------------------------------------------------ FPS y diagnóstico
function startDiag() {
  stopDiag();
  const fps = $('fps'), diag = $('diag');
  const graph = h('canvas', { width: '300', height: '60' }) as HTMLCanvasElement;
  const text = h('div');
  diag.replaceChildren(text, graph);
  diagTimer = window.setInterval(() => {
    const s = Diag.stats();
    fps.hidden = !settings.showFps;
    diag.hidden = !settings.showDiag;
    if (settings.showFps) fps.textContent = `${Math.round(s.fps)} FPS · ${s.avg.toFixed(1)} ms`;
    if (!settings.showDiag) return;
    const mem = (performance as any).memory;
    const p = play?.debugInfo();
    const loads = Diag.loads.slice(-8).map((l) => `  ${l.ms.toFixed(0).padStart(5)} ms  ${l.label.slice(-38)}`).join('\n');
    text.textContent =
`DIAGNÓSTICO (F3)
Render:      ${Diag.renderer} · ${engine?.renderer.width}x${engine?.renderer.height} (${Math.round(Diag.resolutionScale * 100)}%)
FPS:         ${s.fps.toFixed(1)}  (media ${s.avg.toFixed(2)} ms, p99 ${s.p99.toFixed(2)} ms, máx ${s.max.toFixed(1)} ms)
CPU/frame:   ${s.cpuAvg.toFixed(2)} ms
Draw calls:  ${Diag.drawCalls} · sprites ${Diag.sprites}
Texturas:    ${(Diag.textureBytes / 1048576).toFixed(1)} MB en GPU
Memoria JS:  ${mem ? (mem.usedJSHeapSize / 1048576).toFixed(1) + ' MB' : 'n/d (solo Chrome)'}
Audio:       base ${Diag.audioBaseLatency.toFixed(1)} ms · salida ${Diag.audioOutputLatency.toFixed(1)} ms
Reloj:       ${p?.outputTs ? 'getOutputTimestamp' : 'currentTime−latencia'} · jitter ${Diag.syncDrift.toFixed(2)} ms
Último golpe:${Diag.lastInputDelta >= 0 ? ' +' : ' '}${Diag.lastInputDelta.toFixed(1)} ms (+ = tarde)
Canción:     ${p ? (p.songT / 1000).toFixed(2) : '-'} s
Cargas recientes:
${loads}
${Diag.warnings.length ? 'Avisos:\n  ' + Diag.warnings.slice(-5).join('\n  ') : ''}`;
    const g = graph.getContext('2d')!;
    g.clearRect(0, 0, 300, 60);
    g.strokeStyle = 'rgba(255,255,255,.25)'; g.beginPath(); g.moveTo(0, 60 - 16.7 * 1.5); g.lineTo(300, 60 - 16.7 * 1.5); g.stroke();
    g.strokeStyle = '#3ee08f'; g.beginPath();
    const n = Diag.filled;
    for (let i = 0; i < n; i++) {
      const v = Diag.frameTimes[(Diag.idx - n + i + 240) % 240];
      const x = (i / 240) * 300, y = 60 - Math.min(60, v * 1.5);
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  }, 250);
}
function stopDiag() { clearInterval(diagTimer); $('fps').hidden = true; $('diag').hidden = true; }

// ------------------------------------------------------------------ ajustes
function openSettings() {
  const f = $<HTMLFormElement>('settings-form');
  for (const el of Array.from(f.elements) as HTMLInputElement[]) {
    const k = el.name as keyof Settings;
    if (!k || !(k in settings)) continue;
    if (el.type === 'checkbox') el.checked = !!settings[k];
    else if (el.type === 'radio') el.checked = String(settings[k]) === el.value;
    else el.value = String(settings[k]);
  }
  syncSliders();
  renderKeybinds();
  void storageInfo().then((s) => ($('storage-info').textContent = s));
  $<HTMLDialogElement>('dlg-settings').showModal();
}

/** pinta el relleno y el porcentaje de los deslizadores de volumen */
function syncSliders() {
  for (const r of Array.from(document.querySelectorAll<HTMLInputElement>('#settings-form .slider input[type=range]'))) {
    const p = Math.round((Number(r.value) / Number(r.max || 1)) * 100);
    r.style.setProperty('--p', p + '%');
    const out = r.nextElementSibling;
    if (out) out.textContent = p + '%';
  }
}

const SETTINGS_TABS: Record<string, string> = { video: 'Gráficos', audio: 'Audio', game: 'Jugabilidad', keys: 'Controles', data: 'Datos' };
function settingsTab(tab: string) {
  for (const b of Array.from(document.querySelectorAll<HTMLElement>('#dlg-settings .st-tab'))) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const p of Array.from(document.querySelectorAll<HTMLElement>('#dlg-settings .st-panel'))) p.hidden = p.dataset.panel !== tab;
  $('st-heading').textContent = SETTINGS_TABS[tab] ?? '';
}

function bindSettings() {
  const f = $<HTMLFormElement>('settings-form');
  for (const b of Array.from(document.querySelectorAll<HTMLElement>('#dlg-settings .st-tab'))) b.addEventListener('click', () => settingsTab(b.dataset.tab!));
  // botones − / + de los campos numéricos
  for (const b of Array.from(f.querySelectorAll<HTMLButtonElement>('.stepper button[data-step]'))) {
    b.addEventListener('click', () => {
      const input = f.querySelector<HTMLInputElement>(`input[name="${b.dataset.for}"]`)!;
      const step = Number(b.dataset.step);
      const v = Math.min(Number(input.max), Math.max(Number(input.min), Number(input.value) + step));
      input.value = String(Math.round(v * 100) / 100);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  f.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    const k = el.name as keyof Settings;
    if (!k || !(k in settings)) return;
    const def = DEFAULT_SETTINGS[k];
    const v = el.type === 'checkbox' ? el.checked : typeof def === 'number' ? Number(el.value) : el.value;
    saveSettings({ [k]: v } as Partial<Settings>);
    if (k === 'quality' || k === 'maxRes') engine?.applyQuality();
    if (k === 'renderer') toast('El cambio de renderizador se aplica al recargar la página.');
    if (k.endsWith('Vol')) syncSliders();
    if (k.endsWith('Vol')) audio?.setVolumes(settings.masterVol, settings.musicVol, settings.sfxVol);
    if (k === 'downscroll' && play) {
      $('hud-score').classList.toggle('down', settings.downscroll);
      toast(settings.downscroll ? 'Downscroll activado.' : 'Downscroll desactivado.');
    }
  });
  $('btn-reset-settings').addEventListener('click', () => { saveSettings(structuredClone(DEFAULT_SETTINGS)); openSettings(); audio?.setVolumes(settings.masterVol, settings.musicVol, settings.sfxVol); updateKeysHint(); });
  $('btn-clear-cache').addEventListener('click', async () => { await clearModCache(); $('storage-info').textContent = await storageInfo(); });
}

function renderKeybinds() {
  const box = $('keybinds');
  const arrows = ['←', '↓', '↑', '→'];
  const names = ['Izquierda', 'Abajo', 'Arriba', 'Derecha'];
  box.replaceChildren();
  settings.keys.forEach((codes, lane) => {
    const row = h('div', { class: 'kb-row' }, h('span', { class: `kb-arrow l${lane}`, title: names[lane], 'aria-label': names[lane] }, arrows[lane]));
    box.append(row);
    for (let slot = 0; slot < 2; slot++) {
      const b = btn(codes[slot] ? keyLabel(codes[slot]) : '—', () => {
        b.classList.add('wait'); b.textContent = '…';
        const onKey = (e: KeyboardEvent) => {
          e.preventDefault(); e.stopPropagation();
          window.removeEventListener('keydown', onKey, true);
          const keys = settings.keys.map((k) => [...k]);
          if (e.code !== 'Escape') {
            // evita que una tecla quede asignada a dos carriles
            for (const k of keys) for (let i = 0; i < k.length; i++) if (k[i] === e.code) k[i] = '';
            keys[lane][slot] = e.code;
          }
          saveSettings({ keys });
          play?.input.rebuild();
          renderKeybinds(); updateKeysHint();
        };
        window.addEventListener('keydown', onKey, true);
      });
      b.classList.add('kb-key');
      if (!codes[slot]) b.classList.add('empty');
      b.setAttribute('aria-label', `${names[lane]}, tecla ${slot + 1}: ${codes[slot] ? keyLabel(codes[slot]) : 'vacía'}`);
      row.append(b);
    }
  });
}

function updateKeysHint() {
  $('keys-hint').textContent = settings.keys.map((k) => k.filter(Boolean).map(keyLabel).join('/')).join(' ');
}

// ------------------------------------------------------------------ rutas
async function route() {
  const hash = location.hash || '#/';
  const views = { catalog: $('view-catalog'), mod: $('view-mod'), about: $('view-about'), profile: $('view-profile'), podium: $('view-podium'), players: $('view-players') };
  let which: keyof typeof views = 'catalog';
  if (hash.startsWith('#/mod/')) which = 'mod';
  else if (hash.startsWith('#/about')) which = 'about';
  else if (hash.startsWith('#/profile')) which = 'profile';
  else if (hash.startsWith('#/podium')) which = 'podium';
  else if (hash.startsWith('#/players') || hash.startsWith('#/player/')) which = 'players';
  if (which !== 'mod') await stopGame();
  for (const [k, v] of Object.entries(views)) v.hidden = k !== which;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', (a as HTMLElement).dataset.nav === which));
  if (which === 'mod') await showMod(decodeURIComponent(hash.slice(6)));
  if (which === 'profile') {
    const id = hash.startsWith('#/profile/') ? decodeURIComponent(hash.slice(10)) : undefined;
    await renderProfile($('view-profile'), await modInfos(catalog), id, () => void route());
  }
  if (which === 'podium') await renderPodium($('view-podium'), await modInfos(catalog));
  if (which === 'players') {
    if (hash.startsWith('#/player/')) await renderOnlinePlayer($('view-players'), decodeURIComponent(hash.slice(9)));
    else await renderPlayers($('view-players'));
  }
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ arranque
async function main() {
  bindSettings();
  updateKeysHint();
  $('search').addEventListener('input', renderCatalog);
  $('sort').addEventListener('change', renderCatalog);
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-back').addEventListener('click', () => (location.hash = '#/'));
  $('btn-play').addEventListener('click', startGame);
  $('btn-pause').addEventListener('click', togglePause);
  $('btn-restart').addEventListener('click', () => { if (!play) return; overlay(null); play.restart(); engine?.start(play); });
  $('btn-full').addEventListener('click', () => {
    const el = $('game-frame');
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => toast('Pantalla completa no disponible.'));
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'F3') { e.preventDefault(); saveSettings({ showDiag: !settings.showDiag }); }
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden && play && !play.paused && play.started && !play.ended) void togglePause(); });
  window.addEventListener('hashchange', () => void route());
  window.addEventListener('pagehide', () => void stopGame());

  registerSW();
  onProfileChange(() => void renderProfileChip());
  void publishProfile();
  void renderProfileChip();
  await initCatalog();
  await route();

  // API de pruebas automatizadas (E2E/benchmark)
  (window as any).__funkade = {
    get play() { return play?.debugInfo() ?? null; },
    get modId() { return mod?.manifest.id ?? null; },
    diag: () => ({ ...Diag.stats(), drawCalls: Diag.drawCalls, sprites: Diag.sprites, textureMB: Diag.textureBytes / 1048576, renderer: Diag.renderer, loads: Diag.loads, warnings: Diag.warnings }),
    settings,
    saveSettings: (p: Partial<Settings>) => { saveSettings(p); if ('quality' in p || 'maxRes' in p) engine?.applyQuality(); },
    startGame,
    select: (song: string, diff?: string) => { selectSong(song); if (diff) { $<HTMLSelectElement>('diff').value = diff; $('diff-seg').querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String((x as HTMLElement).dataset.d === diff))); } },
    stop: stopGame,
    resetFrames: () => Diag.resetFrames(),
    profile: { current, createProfile, switchProfile, updateProfile, record: async (p: Parameters<typeof recordPlay>[0]) => recordPlay(p, await modInfos(catalog)) },
  };
}

void main();
