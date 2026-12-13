// Comportamiento exacto de Psych Engine 0.4.x (PlayState.hx, Note.hx, NoteSplash.hx, GameOverSubstate.hx de la
// etiqueta 0.4.2) para los mods cuyo ejecutable usa esa versión. Aquí van las piezas autocontenidas; PlayState
// las usa cuando manifest.engine es 'psych-0.4.x'.
import { Sprite } from '../renderer/sprite';

/** Conductor.safeZoneOffset con ClientPrefs.safeFrames = 10 */
export const SAFE_ZONE = (10 / 60) * 1000;

/** popUpScore de 0.4.2: |strumTime − songPosition + 8| frente a la zona segura */
export function legacyRating(noteT: number, songT: number): { rating: 'sick' | 'good' | 'bad' | 'shit'; score: number } {
  const d = Math.abs(noteT - songT + 8);
  if (d > SAFE_ZONE * 0.75) return { rating: 'shit', score: 50 };
  if (d > SAFE_ZONE * 0.5) return { rating: 'bad', score: 100 };
  if (d > SAFE_ZONE * 0.25) return { rating: 'good', score: 200 };
  return { rating: 'sick', score: 350 };
}

/** PlayState.ratingStuff de 0.4.2 */
const RATING_STUFF: [string, number][] = [
  ['You Suck!', 0.2], ['Shit', 0.4], ['Bad', 0.5], ['Bruh', 0.6], ['Meh', 0.69], ['Nice', 0.7], ['Good', 0.8], ['Great', 0.9], ['Sick!', 1], ['Perfect!!', 1],
];

export interface LegacyScore { score: number; misses: number; hits: number; ghost: number; combo: number; pct: number; name: string }

export function newLegacyScore(): LegacyScore { return { score: 0, misses: 0, hits: 0, ghost: 0, combo: 0, pct: NaN, name: '?' }; }

/** RecalculateRating() de 0.4.2 */
export function recalcRating(s: LegacyScore) {
  let pct = s.score / ((s.hits + s.misses - s.ghost) * 350);
  if (!Number.isNaN(pct) && pct < 0) pct = 0;
  if (Number.isNaN(pct)) { s.name = '?'; }
  else if (pct >= 1) { pct = 1; s.name = RATING_STUFF[RATING_STUFF.length - 1][0]; }
  else {
    for (let i = 0; i < RATING_STUFF.length - 1; i++) if (pct < RATING_STUFF[i][1]) { s.name = RATING_STUFF[i][0]; break; }
  }
  s.pct = pct;
}

export function scoreText(s: LegacyScore): string {
  if (s.name === '?') return `Score: ${s.score} | Misses: ${s.misses} | Rating: ${s.name}`;
  return `Score: ${s.score} | Misses: ${s.misses} | Rating: ${s.name} (${Math.floor(s.pct * 100)}%)`;
}

/** sprite con física de Flixel (velocity/acceleration) y desvanecido con retraso, como las puntuaciones de 0.4.2 */
export class FxSprite extends Sprite {
  vx = 0; vy = 0; ax = 0; ay = 0;
  age = 0;
  fadeDelay = 0; fadeDur = 200; lifeEnd = Infinity;
  /** cuenta atrás: alfa 1→0 con cubeInOut durante fadeDur desde el inicio */
  cubeFade = false;
  step(dtMs: number) {
    const dt = dtMs / 1000;
    // FlxObject.updateMotion: la mitad de la aceleración antes y después del desplazamiento
    this.vx += (this.ax * dt) / 2; this.vy += (this.ay * dt) / 2;
    this.x += this.vx * dt; this.y += this.vy * dt;
    this.vx += (this.ax * dt) / 2; this.vy += (this.ay * dt) / 2;
    this.age += dtMs;
    if (this.cubeFade) {
      const p = Math.min(1, this.age / this.fadeDur);
      const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      this.alpha = 1 - e;
    } else if (this.age > this.fadeDelay) this.alpha = Math.max(0, 1 - (this.age - this.fadeDelay) / this.fadeDur);
    this.update(dtMs);
  }
  get dead() { return this.age >= this.lifeEnd; }
}

/** frames de pulsación de StrumNote: 'confirm' se desplaza 13 px (updateConfirmOffset de 0.4.2) */
export const CONFIRM_SHIFT = 13;

export const SPLASH_COLORS = ['purple', 'blue', 'green', 'red'];
