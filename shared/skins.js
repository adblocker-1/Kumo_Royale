// Skins für Figuren (Kleidungsfarben) und Waffen (Lackierung). Freigeschaltet über Level oder Erfolge.
// Der Server prüft beim Beitritt, ob die gewählten Skins freigeschaltet sind; alle sehen sie im Spiel.
import { ACHIEVEMENTS } from './progression.js';

// Figuren: ersetzt Oberteil, Hose, Akzent und Schuhe (Haut, Augen und Haare bleiben die der Figur)
export const CHARACTER_SKINS = [
  { id: 'c-default', name: 'Original', level: 1 },
  { id: 'c-sakura', name: 'Sakura', level: 3, colors: { top: '#ef9fbd', pants: '#6d3a56', accent: '#fff1f6', shoes: '#f6d3e0' } },
  { id: 'c-midnight', name: 'Midnight', level: 7, colors: { top: '#1d2335', pants: '#121624', accent: '#7fd4ff', shoes: '#2b3248' } },
  { id: 'c-forest', name: 'Forest Ranger', level: 12, colors: { top: '#466340', pants: '#4b4234', accent: '#cfe582', shoes: '#5b4733' } },
  { id: 'c-ember', name: 'Ember', level: 18, colors: { top: '#951f16', pants: '#251817', accent: '#ffb347', shoes: '#3b211b' } },
  { id: 'c-arctic', name: 'Arctic', level: 25, colors: { top: '#eef4fb', pants: '#b6c8dc', accent: '#4fb6f0', shoes: '#f8fbff' } },
  { id: 'c-royal', name: 'Royal Violet', level: 35, colors: { top: '#4c2a7c', pants: '#25173f', accent: '#f4c95d', shoes: '#e9bf54' } },
  { id: 'c-koi', name: 'Koi', level: 50, colors: { top: '#f47a2e', pants: '#f7efe2', accent: '#1f2b45', shoes: '#c43c25' } },
  { id: 'c-celestial', name: 'Celestial', level: 75, colors: { top: '#1b2f6b', pants: '#0f1838', accent: '#ffe27a', shoes: '#d9e4ff' } },
  // Erfolge
  { id: 'c-ronin', name: 'Ronin', achievement: 'blade-master', colors: { top: '#2e2a2a', pants: '#3b2f2a', accent: '#d23c3c', shoes: '#1c1919' } },
  { id: 'c-shadow', name: 'Shadow', achievement: 'centurion', colors: { top: '#121216', pants: '#0b0b0e', accent: '#b04cff', shoes: '#1a1a20' } },
  { id: 'c-champion', name: 'Champion', achievement: 'champion', colors: { top: '#fbf7ec', pants: '#e9dfc7', accent: '#e2a93b', shoes: '#d8a23a' } },
];

// Waffen: Lackfarbe des Waffenkörpers (Seltenheits-Motiv und Leuchtringe bleiben), metal = metallisch glänzend
export const WEAPON_SKINS = [
  { id: 'w-default', name: 'Factory', level: 1 },
  { id: 'w-camo', name: 'Field Camo', level: 4, tint: '#6e7d48', mix: 0.55 },
  { id: 'w-sakura', name: 'Sakura', level: 9, tint: '#f3a1c2', mix: 0.6 },
  { id: 'w-arctic', name: 'Arctic', level: 15, tint: '#eef4fa', mix: 0.7 },
  { id: 'w-crimson', name: 'Crimson', level: 22, tint: '#a8232d', mix: 0.6 },
  { id: 'w-ocean', name: 'Deep Ocean', level: 30, tint: '#1d5f9e', mix: 0.6 },
  { id: 'w-sunset', name: 'Sunset', level: 40, tint: '#ff8a4c', mix: 0.6 },
  { id: 'w-neon', name: 'Neon', level: 60, tint: '#38f2c8', mix: 0.65, glow: 0.35 },
  // Erfolge
  { id: 'w-obsidian', name: 'Obsidian', achievement: 'headhunter', tint: '#141418', mix: 0.8, metal: 0.6 },
  { id: 'w-jade', name: 'Jade', achievement: 'globetrotter', tint: '#3fae7c', mix: 0.7, metal: 0.35 },
  { id: 'w-gold', name: 'Gold', achievement: 'ranked-gold', tint: '#f2c14e', mix: 0.85, metal: 0.9 },
  { id: 'w-diamond', name: 'Diamond', achievement: 'ranked-diamond', tint: '#bfefff', mix: 0.8, metal: 0.7, glow: 0.25 },
];

export const DEFAULT_CHARACTER_SKIN = 'c-default';
export const DEFAULT_WEAPON_SKIN = 'w-default';

const byId = new Map([...CHARACTER_SKINS, ...WEAPON_SKINS].map((s) => [s.id, s]));

export function skinById(id) {
  return byId.get(id) || null;
}

export function characterSkin(id) {
  const s = byId.get(id);
  return s && id.startsWith('c-') ? s : CHARACTER_SKINS[0];
}

export function weaponSkin(id) {
  const s = byId.get(id);
  return s && id.startsWith('w-') ? s : WEAPON_SKINS[0];
}

// Wie wird der Skin freigeschaltet? (Text für das Menü)
export function unlockText(skin) {
  if (skin.achievement) {
    const a = ACHIEVEMENTS.find((x) => x.id === skin.achievement);
    return `Achievement “${a ? a.name : skin.achievement}”`;
  }
  return skin.level > 1 ? `Level ${skin.level}` : 'Always available';
}

// Freigeschaltet bei diesem Level und diesen Erfolgen?
export function skinUnlocked(skin, level, achievements) {
  if (!skin) return false;
  if (skin.achievement) {
    const owned = achievements instanceof Set ? achievements : new Set(achievements || []);
    return owned.has(skin.achievement);
  }
  return (level || 1) >= (skin.level || 1);
}

// Alle freigeschalteten Skin-IDs
export function unlockedSkins(level, achievements) {
  return [...CHARACTER_SKINS, ...WEAPON_SKINS].filter((s) => skinUnlocked(s, level, achievements)).map((s) => s.id);
}

// Skins, die genau durch diesen Aufstieg bzw. diese Erfolge neu dazukommen
export function newlyUnlocked(levelBefore, levelAfter, achievementsBefore, achievementsAfter) {
  const before = new Set(unlockedSkins(levelBefore, achievementsBefore));
  return unlockedSkins(levelAfter, achievementsAfter).filter((id) => !before.has(id));
}

// Gewählte Skins prüfen: nicht freigeschaltet oder unbekannt = Standard
export function sanitizeSkins(wanted, level, achievements) {
  const w = wanted && typeof wanted === 'object' ? wanted : {};
  const c = skinById(String(w.character || ''));
  const g = skinById(String(w.weapon || ''));
  return {
    character: c && c.id.startsWith('c-') && skinUnlocked(c, level, achievements) ? c.id : DEFAULT_CHARACTER_SKIN,
    weapon: g && g.id.startsWith('w-') && skinUnlocked(g, level, achievements) ? g.id : DEFAULT_WEAPON_SKIN,
  };
}

// Figur mit Skin: Kopie der Figurdefinition mit ersetzten Kleidungsfarben
export function skinnedCharacter(def, skinId) {
  const skin = characterSkin(skinId);
  if (!skin.colors) return def;
  return { ...def, skin: skin.id, colors: { ...def.colors, ...skin.colors } };
}

// Zufälliger Skin für KI-Gegner (etwa jeder Dritte trägt einen; nur Level-Skins, keine Erfolgs-Skins)
export function randomBotSkins(rand) {
  const levelSkins = (list) => list.filter((s) => !s.achievement && s.level > 1 && s.level <= 40);
  const pickFrom = (list) => list[Math.floor(rand() * list.length)].id;
  return {
    character: rand() < 0.35 ? pickFrom(levelSkins(CHARACTER_SKINS)) : DEFAULT_CHARACTER_SKIN,
    weapon: rand() < 0.3 ? pickFrom(levelSkins(WEAPON_SKINS)) : DEFAULT_WEAPON_SKIN,
  };
}
