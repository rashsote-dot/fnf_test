import type { InternalCharacter } from '../core/types';
import type { Atlas } from '../renderer/atlas';
import { Animator, Sprite } from '../renderer/sprite';
import type { Frame } from '../renderer/texture';

const SING = ['singLEFT', 'singDOWN', 'singUP', 'singRIGHT'];

export class Character extends Sprite {
  holdTimer = 0;
  danced = false;
  specialAnim = false; // 'hey' y similares: no se interrumpen con el baile
  baseW = 0; baseH = 0;
  danceSpeed = 1;
  stunned = false;
  /** compensación de texturas reempaquetadas (1 = sin cambios) */
  texMul = 1;
  /** posición del grupo (dadGroup/boyfriendGroup/gfGroup en Psych) */
  groupX = 0; groupY = 0;
  idleSuffix = '';
  /** frames del icono de vida (normal, perdiendo) y su compensación de textura */
  iconFrames?: Frame[];
  iconMul = 1;

  constructor(public def: InternalCharacter, atlas: Atlas, public isPlayer: boolean) {
    super();
    const an = new Animator();
    for (const a of def.anims) an.addFromAtlas(atlas, a.name, a.prefix, a.fps, a.loop, a.indices, a.offset);
    this.anim = an;
    this.texMul = atlas.texMul;
    this.scaleX = this.scaleY = def.scale * atlas.texMul;
    this.flipX = def.flipX;
    const idle = an.has('danceLeft') ? 'danceLeft' : 'idle';
    an.play(idle, true);
    const f = an.current ?? atlas.frames[0];
    this.baseW = (f?.fw ?? 100) * this.scaleX;
    this.baseH = (f?.fh ?? 100) * this.scaleY;
    this.update(0);
  }

  /** Recalcula las dimensiones usadas para el punto central tras cambiar la escala. */
  refreshBaseSize() {
    const f = this.anim?.current ?? this.frame;
    this.baseW = (f?.fw ?? 100) * this.scaleX;
    this.baseH = (f?.fh ?? 100) * this.scaleY;
  }

  /** Aplica el zoom global de escenarios pixelados de Psych sin alterar el zoom propio del personaje. */
  setStageScale(multiplier: number) {
    const m = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
    this.scaleX = this.def.scale * this.texMul * m;
    this.scaleY = this.def.scale * this.texMul * m;
    this.refreshBaseSize();
  }

  /** coloca al personaje según el punto del escenario */
  place(x: number, y: number) {
    this.groupX = x; this.groupY = y;
    if (this.def.anchor === 'feet') {
      this.x = x - this.baseW / 2 + this.def.position[0];
      this.y = y - this.baseH + this.def.position[1];
    } else {
      this.x = x + this.def.position[0];
      this.y = y + this.def.position[1];
    }
  }

  midX() { return this.x + this.baseW / 2; }
  midY() { return this.y + this.baseH / 2; }

  sing(lane: number, miss: boolean, suffix = '') {
    const an = this.anim!;
    let name = SING[lane] + (miss ? 'miss' : '') + suffix;
    if (!an.has(name)) name = SING[lane] + (miss ? 'miss' : '');
    this.setColor('#ffffff');
    if (!an.has(name)) {
      if (!miss) return;
      name = SING[lane];
      this.setColor('#8080ff'); // sin animación de fallo: tinte azul, como hace Psych
    }
    an.play(name, true);
    this.holdTimer = 0;
    this.specialAnim = false;
  }

  playSpecial(name: string, force = true) {
    if (this.anim!.play(name, force)) { this.specialAnim = true; this.holdTimer = 0; this.setColor('#ffffff'); }
  }

  /**
   * Baile en el beat. force=false reproduce Character.dance() de Psych, que llama a playAnim('idle') sin forzar:
   * si la animación de reposo sigue en curso no se reinicia.
   */
  dance(beat: number, force = true) {
    const an = this.anim!;
    if (this.specialAnim && !an.finished) return;
    const n = an.name;
    if (n.startsWith('sing')) return; // aún cantando: updateHold vuelve al baile cuando expire
    if (beat % Math.max(1, Math.round(this.def.danceEvery * this.danceSpeed)) !== 0) return;
    this.danceNow(force);
  }

  /** Character.dance() de Psych sin la comprobación de beat */
  danceNow(force = true) {
    const an = this.anim!;
    this.specialAnim = false;
    this.setColor('#ffffff');
    const sx = this.idleSuffix;
    if (an.has('danceLeft' + sx)) { this.danced = !this.danced; an.play((this.danced ? 'danceRight' : 'danceLeft') + sx, true); }
    else if (an.has('idle' + sx)) an.play('idle' + sx, force);
    else if (!sx && an.has('idle')) an.play('idle', force);
  }

  /** fuerza el baile aunque esté cantando (characterDance de Psych) */
  forceDance() { this.specialAnim = false; this.holdTimer = 0; const n = this.anim!.name; if (n.startsWith('sing')) this.anim!.cur = null; this.dance(0); }

  /** llamado cada frame; stepMs = duración de un paso (1/4 de beat) */
  updateHold(dtMs: number, stepMs: number, holdingKey: boolean, legacy = false) {
    const an = this.anim!;
    if (legacy) {
      // Psych 0.4: Boyfriend vuelve a 'idle' (desde el frame 10) al acabar la animación de fallo
      if (this.isPlayer && an.name.endsWith('miss') && an.finished && an.has('idle')) {
        an.play('idle', true);
        const len = an.cur?.frames.length ?? 1;
        an.frame = Math.min(10, len - 1);
        return;
      }
      if (!an.name.startsWith('sing')) { if (this.isPlayer) this.holdTimer = 0; return; }
      this.holdTimer += dtMs;
      if (this.isPlayer && (holdingKey || an.name.endsWith('miss'))) return;
      if (this.holdTimer >= stepMs * this.def.singDuration) { this.holdTimer = 0; this.danceNow(false); }
      return;
    }
    if (!an.name.startsWith('sing')) return;
    this.holdTimer += dtMs;
    // el jugador mantiene la pose mientras sostenga la tecla (como en el juego original)
    if (this.isPlayer && holdingKey) { this.holdTimer = 0; return; }
    if (this.holdTimer > stepMs * this.def.singDuration * 1.1) {
      this.holdTimer = 0;
      this.setColor('#ffffff');
      if (an.has('danceLeft')) an.play(this.danced ? 'danceRight' : 'danceLeft', true);
      else an.play('idle', true);
    }
  }
}
