// Fortschritt im Menü: Profil mit Statistikseite, Erfolgen, Skin-Auswahl und Ranked-Wertung,
// Level-Anzeige an der Kontozeile, Ranked-Schalter und die Belohnungen nach einer Partie.
import { levelFromXp, ACHIEVEMENTS, achievementById } from '../../shared/progression.js';
import { CHARACTER_SKINS, WEAPON_SKINS, skinById, skinUnlocked, unlockText, DEFAULT_CHARACTER_SKIN, DEFAULT_WEAPON_SKIN } from '../../shared/skins.js';
import { TIERS, tierFor, seasonAt, START_RATING } from '../../shared/ranked.js';
import { WEAPONS, weaponIndex } from '../../shared/weapons.js';
import { getCharacter } from '../../shared/characters.js';
import { getMap } from '../../shared/maps.js';
import { teamModeName } from '../../shared/teams.js';

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const num = (n) => Number(n || 0).toLocaleString('en-US');

const CAUSE_NAMES = { frag: 'Frag grenade', crash: 'Vehicle' };
export function weaponName(id) {
  return WEAPONS[id]?.name || CAUSE_NAMES[id] || id;
}

function playTime(seconds) {
  const m = Math.round((seconds || 0) / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function ago(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function dateText(ms) {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Stufenabzeichen (Bronze … Master) mit Wertung
export function tierBadge(rating, { small = false } = {}) {
  const t = tierFor(rating);
  return `<span class="tier-badge${small ? ' small' : ''}" style="--tier:${t.color}"><i aria-hidden="true"></i>${t.name}${rating != null ? ` <b>${Math.round(rating)}</b>` : ''}</span>`;
}

// Farbfeld einer Figur bzw. Waffe mit Skin (Vorschau in der Auswahl)
function skinSwatch(skin, kind, def) {
  if (kind === 'character') {
    const c = { ...def.colors, ...(skin.colors || {}) };
    return `<span class="swatch fig" style="--a:${c.top};--b:${c.pants};--c:${c.accent};--d:${c.shoes}"></span>`;
  }
  return `<span class="swatch gun${skin.metal ? ' metal' : ''}${skin.glow ? ' glow' : ''}" style="--a:${skin.tint || '#3a3f4b'}"></span>`;
}

export class ProgressUi {
  /**
   * @param {object} o
   * @param {() => object|null} o.getAccount   angemeldetes Konto oder null
   * @param {() => string} o.getCharacter      ausgewählte Figur im Menü
   * @param {(look) => void} o.onLook          Skins/Waffe der Figur im Hauptmenü zeigen
   * @param {(tab) => void} [o.onSignIn]        Startbildschirm zum Anmelden öffnen
   */
  constructor({ getAccount, getCharacter: getChar, onLook, onSignIn }) {
    this.getAccount = getAccount;
    this.getChar = getChar;
    this.onLook = onLook;
    this.onSignIn = onSignIn;
    this.profile = null; // eigenes Profil (angemeldet)
    this.viewing = null; // gerade gezeigtes Profil
    this.tab = 'stats';
    this.dialog = $('profile');
    for (const b of this.dialog.querySelectorAll('[data-ptab]')) b.addEventListener('click', () => this.select(b.dataset.ptab));
    this.dialog.addEventListener('close', () => this.showLook(false));
    $('btn-skins').addEventListener('click', () => this.open('skins'));
    $('ranked-input').addEventListener('change', () => this.updateRankedHint());
    this.dialog.querySelector('[role="tablist"]').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const tabs = [...this.dialog.querySelectorAll('[data-ptab]')].filter((t) => !t.hidden);
      const i = tabs.findIndex((t) => t.dataset.ptab === this.tab);
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      this.select(next.dataset.ptab);
      next.focus();
    });
  }

  // Eigenes Profil laden (nach Anmelden, nach einer Partie). Gast = null.
  async refresh() {
    if (!this.getAccount()) {
      this.profile = null;
      this.updateBadge();
      return null;
    }
    try {
      const res = await fetch('/api/profile', { cache: 'no-store', credentials: 'same-origin' });
      const data = await res.json();
      this.profile = data.ok ? data.profile : null;
    } catch {
      this.profile = null;
    }
    this.updateBadge();
    return this.profile;
  }

  // Level an der Kontozeile, Ranked-Schalter und Skins der Menüfigur
  updateBadge() {
    const p = this.profile;
    const badge = $('account-badge');
    badge.hidden = !this.getAccount();
    badge.textContent = p ? `Lv ${p.level.level}` : 'Account';
    badge.title = p ? `${num(p.level.into)} / ${num(p.level.need)} XP to level ${p.level.level + 1}` : '';
    this.updateRankedHint();
    this.showLook(this.dialog.open && this.tab === 'skins');
  }

  ranked() {
    return !!this.getAccount() && $('ranked-input').checked;
  }

  updateRankedHint() {
    const input = $('ranked-input');
    const signedIn = !!this.getAccount();
    input.disabled = !signedIn;
    if (!signedIn) input.checked = false;
    const season = seasonAt();
    const r = this.profile?.ranked;
    $('ranked-hint').innerHTML = signedIn
      ? `Season ${season.number} · ${r ? tierBadge(r.rating, { small: true }) : tierBadge(START_RATING, { small: true })}`
      : 'Sign in to play Ranked';
    const on = this.ranked();
    $('code-input').disabled = on;
    document.querySelector('#menu .room')?.classList.toggle('off', on);
    $('btn-multi').classList.toggle('ranked', on);
    $('btn-multi').querySelector('span').firstChild.textContent = on ? 'Ranked match' : 'Multiplayer';
    if (on) $('multi-hint').textContent = 'Elo rating · AI fills up';
    else document.dispatchEvent(new CustomEvent('kumo:hints'));
  }

  // Skins der Menüfigur: in der Skin-Auswahl mit Gewehr in der Hand (Waffen-Skin sichtbar), sonst Klinge
  showLook(skinsOpen, preview = null) {
    const eq = this.profile?.skins.equipped || { character: DEFAULT_CHARACTER_SKIN, weapon: DEFAULT_WEAPON_SKIN };
    const look = { ...eq, ...(preview || {}) };
    this.onLook({ skin: look.character, weaponSkin: look.weapon, weapon: skinsOpen ? weaponIndex('rifle') : 0 });
  }

  // Profil öffnen: ohne Namen das eigene, sonst das einer anderen Person (nur ansehen)
  async open(tab = 'stats', name = null) {
    const own = !name || (this.getAccount() && name.toLowerCase() === this.getAccount().name.toLowerCase());
    this.dialog.classList.toggle('other', !own);
    if (!this.dialog.open) this.dialog.showModal();
    $('pf-body').classList.add('loading');
    let profile = null;
    let error = '';
    if (own) {
      profile = this.getAccount() ? await this.refresh() : null;
      if (this.getAccount() && !profile) error = 'Could not load your profile. Please try again.';
    } else {
      try {
        const res = await fetch(`/api/player/${encodeURIComponent(name)}`, { cache: 'no-store' });
        const data = await res.json();
        if (data.ok) profile = data.profile;
        else error = data.error || 'No player with this name.';
      } catch {
        error = 'Server unreachable.';
      }
    }
    $('pf-body').classList.remove('loading');
    this.viewing = profile;
    this.render(profile, own, error);
    this.select(!own && tab === 'skins' ? 'stats' : tab);
  }

  select(tab) {
    this.tab = tab;
    for (const t of this.dialog.querySelectorAll('[data-ptab]')) t.setAttribute('aria-selected', String(t.dataset.ptab === tab));
    for (const p of this.dialog.querySelectorAll('[data-ppanel]')) p.hidden = p.dataset.ppanel !== tab;
    // Skin-Auswahl am Rand, damit man die Figur in der Mitte sieht
    this.dialog.classList.toggle('side', tab === 'skins');
    this.showLook(tab === 'skins' && this.dialog.open && !this.dialog.classList.contains('other'));
  }

  render(p, own, error) {
    const guest = own && !this.getAccount();
    $('pf-guest').hidden = !guest;
    $('pf-error').textContent = error || '';
    this.dialog.querySelector('[data-ptab="skins"]').hidden = !own;
    const lv = p ? p.level : levelFromXp(0);
    $('profile-title').textContent = p ? p.name : guest ? 'Guest' : 'Profile';
    $('pf-level').textContent = lv.level;
    $('pf-xpfill').style.width = lv.max ? '100%' : `${(lv.into / lv.need) * 100}%`;
    $('pf-xptext').textContent = p ? (lv.max ? `Max level · ${num(p.xp)} XP` : `${num(lv.into)} / ${num(lv.need)} XP to level ${lv.level + 1} · ${num(p.xp)} XP total`) : 'Sign in to collect XP';
    $('pf-since').textContent = p?.since ? `Playing since ${dateText(Date.parse(p.since))}` : '';
    $('pf-rank').innerHTML = p ? `<span>Ranked S${p.ranked.season}</span>${tierBadge(p.ranked.rating)}` : '';
    this.renderStats(p);
    this.renderAchievements(p);
    this.renderSkins(own ? p : null, guest);
    this.renderRanked(p);
  }

  renderStats(p) {
    const s = p?.stats;
    const tiles = s ? [
      ['Matches', num(s.matches)], ['Wins', num(s.wins)], ['Win rate', `${s.winRate} %`],
      ['Eliminations', num(s.kills)], ['Deaths', num(s.deaths)], ['K/D', s.kd.toFixed(2)],
      ['Damage', num(s.damage)], ['Avg. damage', num(s.avgDamage)], ['Headshots', num(s.headshots)],
      ['Top 10', num(s.top10)], ['Best place', s.bestPlace ? `#${s.bestPlace}` : '–'], ['Longest elim.', s.longestKill ? `${Math.round(s.longestKill)} m` : '–'],
      ['Revives', num(s.revives)], ['Duo / Squad wins', `${s.duoWins} / ${s.squadWins}`], ['Time played', playTime(s.playSeconds)],
    ] : [];
    $('pf-tiles').innerHTML = tiles.map(([k, v]) => `<li><span>${k}</span><b>${esc(v)}</b></li>`).join('');
    const fav = p?.favoriteWeapon;
    $('pf-fav').innerHTML = fav
      ? `<span>Favourite weapon</span><b>${esc(weaponName(fav.weapon))}</b><small>${num(fav.kills)} eliminations</small>`
      : '<span>Favourite weapon</span><b>–</b><small>Eliminate someone to find out</small>';
    const top = (p?.weaponKills || []).slice(0, 8);
    const max = Math.max(1, ...top.map((w) => w.kills));
    $('pf-weapons').innerHTML = top.length
      ? top.map((w) => `<li><span>${esc(weaponName(w.weapon))}</span><i style="--w:${(w.kills / max) * 100}%"></i><b>${num(w.kills)}</b></li>`).join('')
      : '<li class="muted">No eliminations yet.</li>';
    const recent = p?.recent || [];
    $('pf-recent').innerHTML = recent.length
      ? recent.map((m) => `<tr class="${m.place === 1 ? 'win' : ''}"><td>#${m.place}<small>/${m.team > 1 ? Math.ceil(m.participants / m.team) : m.participants}</small></td>`
        + `<td>${esc(m.map ? getMap(m.map).name : '–')}<small>${esc(teamModeName(m.team || 1))}${m.ranked ? ' · Ranked' : m.mode === 'single' ? ' · vs AI' : ''}</small></td>`
        + `<td>${m.kills}</td><td>${num(m.damage)}</td><td>${esc(getCharacter(m.character).name)}</td><td class="muted">${ago(m.endedAt)}</td></tr>`).join('')
      : '<tr><td colspan="6" class="muted">No matches yet.</td></tr>';
  }

  renderAchievements(p) {
    const got = new Map((p?.achievements || []).map((a) => [a.id, a.at]));
    $('pf-ach-count').textContent = `${got.size} / ${ACHIEVEMENTS.length}`;
    $('pf-achievements').innerHTML = ACHIEVEMENTS.map((a) => {
      const at = got.get(a.id);
      const reward = a.skin ? ` · skin “${esc(skinById(a.skin)?.name)}”` : '';
      return `<li class="${at ? 'got' : ''}"><i aria-hidden="true">${at ? '★' : '☆'}</i><div><b>${esc(a.name)}</b><span>${esc(a.desc)}</span>`
        + `<small>+${a.xp} XP${reward}${at ? ` · ${ago(at)}` : ''}</small></div></li>`;
    }).join('');
  }

  renderSkins(p, guest) {
    const level = p?.level.level || 1;
    const owned = new Set((p?.achievements || []).map((a) => a.id));
    const eq = p?.skins.equipped || { character: DEFAULT_CHARACTER_SKIN, weapon: DEFAULT_WEAPON_SKIN };
    const def = getCharacter(this.getChar());
    const grid = (list, kind) => list.map((s) => {
      const open = !guest && skinUnlocked(s, level, owned);
      const on = eq[kind] === s.id;
      return `<button type="button" class="skin${on ? ' on' : ''}${open ? '' : ' locked'}" data-skin="${s.id}" data-kind="${kind}" aria-pressed="${on}" ${open ? '' : 'aria-disabled="true"'}>`
        + `${skinSwatch(s, kind, def)}<b>${esc(s.name)}</b><small>${open ? (on ? 'Equipped' : 'Click to equip') : `🔒 ${esc(unlockText(s))}`}</small></button>`;
    }).join('');
    $('pf-skins-char').innerHTML = grid(CHARACTER_SKINS, 'character');
    $('pf-skins-weapon').innerHTML = grid(WEAPON_SKINS, 'weapon');
    $('pf-skin-note').textContent = guest ? 'Sign in to unlock and equip skins.' : 'Everyone in the match sees your skins. Character skins change the clothes of every character.';
    for (const b of this.dialog.querySelectorAll('.skin')) {
      b.addEventListener('mouseenter', () => this.showLook(true, { [b.dataset.kind]: b.dataset.skin }));
      b.addEventListener('mouseleave', () => this.showLook(true));
      b.addEventListener('click', () => this.equip(b.dataset.kind, b.dataset.skin, b));
    }
  }

  async equip(kind, id, button) {
    if (button.classList.contains('locked') || !this.profile) return;
    try {
      const res = await fetch('/api/profile/skins', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', cache: 'no-store',
        body: JSON.stringify({ [kind]: id }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      this.profile.skins.equipped = data.skins;
    } catch (err) {
      $('pf-skin-note').textContent = err?.message || 'Could not save your skin.';
      return;
    }
    this.renderSkins(this.profile, false);
    this.showLook(true);
  }

  renderRanked(p) {
    const r = p?.ranked;
    const season = seasonAt();
    const rating = r ? r.rating : START_RATING;
    const t = tierFor(rating);
    const next = TIERS.find((x) => x.min > rating);
    $('pf-season').innerHTML = `<b>Season ${season.number}</b> · ${dateText(season.start)} – ${dateText(season.end - 1)}`;
    $('pf-ranked-card').innerHTML = `${tierBadge(rating)}`
      + `<p>${r && r.games ? `${r.games} ranked ${r.games === 1 ? 'match' : 'matches'} · ${r.wins} wins · ${r.kills} eliminations · peak ${Math.round(r.peak)}` : 'No ranked match this season yet.'}</p>`
      + `<p class="muted">${next ? `${next.min - Math.round(rating)} points to ${next.name}` : 'Highest tier reached.'}</p>`;
    $('pf-tiers').innerHTML = TIERS.map((x) => `<li class="${x.id === t.id ? 'on' : ''}" style="--tier:${x.color}"><i></i><b>${x.name}</b><span>${x.min}+</span></li>`).join('');
    const hist = r?.history || [];
    $('pf-history').innerHTML = hist.length
      ? hist.map((h) => `<li>Season ${h.season}: ${tierBadge(h.peak, { small: true })} <span class="muted">final ${Math.round(h.rating)} · ${h.games} matches</span></li>`).join('')
      : '<li class="muted">No earlier seasons.</li>';
  }

  // Ergebnis nach der Partie: XP-Leiste, Aufstieg, Erfolge, neue Skins, Ranked-Wertung
  renderResult(d) {
    const box = $('results-progress');
    const vic = $('victory-xp');
    if (!d) {
      box.innerHTML = '';
      vic.textContent = '';
      return;
    }
    const total = d.xp.total + (d.achievementXp || 0);
    const parts = d.xp.parts.map((x) => `<li><span>${esc(x.label)}</span><b>+${num(x.xp)}</b></li>`).join('')
      + (d.achievementXp ? `<li class="ach"><span>Achievements</span><b>+${num(d.achievementXp)}</b></li>` : '');
    let head;
    if (d.guest) {
      head = `<div class="rp-head"><b>+${num(total)} XP</b><span>Guests do not keep XP. <a href="#" id="rp-signin">Sign in</a> to level up and unlock skins.</span></div>`;
    } else if (d.level) {
      const lv = d.level;
      const up = d.levelBefore && lv.level > d.levelBefore;
      head = `<div class="rp-head${up ? ' up' : ''}"><b>+${num(total)} XP</b><span>${up ? `Level up! ${d.levelBefore} → <em>${lv.level}</em>` : `Level ${lv.level}`}</span></div>`
        + `<div class="rp-bar"><i style="width:${lv.max ? 100 : (lv.into / lv.need) * 100}%"></i><small>${lv.max ? 'Max level' : `${num(lv.into)} / ${num(lv.need)} XP`}</small></div>`;
    } else {
      head = `<div class="rp-head"><b>+${num(total)} XP</b><span>Progress could not be saved this time.</span></div>`;
    }
    const ach = (d.achievements || []).map((id) => achievementById(id)).filter(Boolean)
      .map((a) => `<li class="rp-ach">★ <b>${esc(a.name)}</b> <span>${esc(a.desc)}</span></li>`).join('');
    const skins = (d.skins || []).map((id) => skinById(id)).filter(Boolean)
      .map((s) => `<li class="rp-skin">🎨 New skin: <b>${esc(s.name)}</b> <span>(${s.id.startsWith('c-') ? 'character' : 'weapon'})</span></li>`).join('');
    const rk = d.ranked
      ? `<div class="rp-ranked"><span>Ranked S${d.ranked.season}</span>${tierBadge(d.ranked.after)}<b class="${d.ranked.delta >= 0 ? 'plus' : 'minus'}">${d.ranked.delta >= 0 ? '+' : ''}${d.ranked.delta}</b>`
        + `${d.ranked.tierAfter !== d.ranked.tierBefore ? `<em>${TIERS.findIndex((x) => x.id === d.ranked.tierAfter) > TIERS.findIndex((x) => x.id === d.ranked.tierBefore) ? 'Promoted!' : 'Demoted'}</em>` : ''}</div>`
      : '';
    box.innerHTML = `${head}${rk}<ul class="rp-parts">${parts}</ul>${ach || skins ? `<ul class="rp-new">${ach}${skins}</ul>` : ''}`;
    $('rp-signin')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.onSignIn?.();
    });
    const lvText = !d.guest && d.level ? ` · Level ${d.level.level}${d.levelBefore && d.level.level > d.levelBefore ? ' ▲' : ''}` : '';
    vic.textContent = `+${num(total)} XP${lvText}${d.ranked ? ` · Ranked ${d.ranked.delta >= 0 ? '+' : ''}${d.ranked.delta}` : ''}`;
  }
}
