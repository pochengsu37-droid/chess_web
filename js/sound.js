/**
 * Web Audio Synthesized Tactile Chess Sound Effects
 * Zero external audio files required; works offline and via file:// or http://.
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  class SoundManager {
    constructor() {
      this.ctx = null;
      let saved = null;
      try {
        saved = global.localStorage ? global.localStorage.getItem('chess_sound_enabled') : null;
      } catch (_) {}
      this.enabled = saved === null ? true : saved === 'true';
      this._unlockBound = this._unlockAudio.bind(this);
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('pointerdown', this._unlockBound, { once: true, passive: true });
        global.addEventListener('keydown', this._unlockBound, { once: true, passive: true });
      }
    }

    _unlockAudio() {
      if (!this.enabled) return;
      const ctx = this._ensureContext(true);
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    }

    _ensureContext(allowCreate = false) {
      if (!this.enabled) return null;
      if (!this.ctx && allowCreate) {
        try {
          const AudioCtx = global.AudioContext || global.webkitAudioContext;
          if (!AudioCtx) return null;
          this.ctx = new AudioCtx();
        } catch (_) {
          this.ctx = null;
          return null;
        }
      }
      if (!this.ctx) {
        try {
          const AudioCtx = global.AudioContext || global.webkitAudioContext;
          if (!AudioCtx) return null;
          this.ctx = new AudioCtx();
        } catch (_) {
          return null;
        }
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    setEnabled(val) {
      this.enabled = !!val;
      if (!this.enabled && this.ctx && typeof this.ctx.suspend === 'function') {
        this.ctx.suspend().catch(() => {});
      }
      try {
        if (global.localStorage) {
          global.localStorage.setItem('chess_sound_enabled', String(this.enabled));
        }
      } catch (_) {}
    }

    isEnabled() {
      return this.enabled;
    }

    _woodTap(timeOffset = 0, freq = 185, gainPeak = 0.22, duration = 0.065) {
      const ctx = this._ensureContext();
      // Do not queue sounds while AudioContext is suspended (prevents blast on first click)
      if (!ctx || ctx.state !== 'running') return;
      const now = ctx.currentTime + timeOffset;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(45, freq * 0.42), now + duration);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => {
        try {
          osc.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch (_) {}
      };

      osc.start(now);
      osc.stop(now + duration + 0.01);
    }

    _tone(timeOffset, freq, gainPeak, duration, type = 'sine') {
      const ctx = this._ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const now = ctx.currentTime + timeOffset;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch (_) {}
      };

      osc.start(now);
      osc.stop(now + duration + 0.01);
    }

    playForMove(move, status) {
      if (!this.enabled || !move) return;

      if (status && status.isGameOver) {
        this._woodTap(0, 210, 0.22, 0.06);
        if (status.outcome === 'checkmate') {
          this._tone(0.04, 523.25, 0.12, 0.16, 'triangle');
          this._tone(0.16, 659.25, 0.14, 0.28, 'triangle');
        } else {
          this._tone(0.05, 440, 0.1, 0.18, 'sine');
          this._tone(0.18, 392, 0.1, 0.22, 'sine');
        }
        return;
      }

      if (move.inCheck) {
        this._woodTap(0, 240, 0.24, 0.06);
        this._tone(0.02, 587.33, 0.12, 0.16, 'triangle');
        return;
      }

      if (move.promotion) {
        this._woodTap(0, 220, 0.22, 0.06);
        this._tone(0.03, 523.25, 0.1, 0.12, 'sine');
        this._tone(0.11, 783.99, 0.12, 0.18, 'sine');
        return;
      }

      if (move.flags && (move.flags.includes('k') || move.flags.includes('q'))) {
        this._woodTap(0, 190, 0.2, 0.055);
        this._woodTap(0.075, 225, 0.18, 0.055);
        return;
      }

      if (move.captured) {
        this._woodTap(0, 290, 0.28, 0.05);
        this._woodTap(0.015, 145, 0.22, 0.075);
        return;
      }

      // Normal move
      this._woodTap(0, 195, 0.22, 0.06);
    }

    playSelect() {
      this._woodTap(0, 320, 0.06, 0.025);
    }

    playIllegal() {
      this._tone(0, 130, 0.12, 0.09, 'sawtooth');
    }

    playGameStart() {
      if (!this.enabled) return;
      this._woodTap(0, 210, 0.16, 0.05);
      this._tone(0.02, 523.25, 0.1, 0.13, 'triangle');
      this._tone(0.1, 659.25, 0.11, 0.15, 'triangle');
      this._tone(0.18, 783.99, 0.12, 0.24, 'triangle');
    }
  }

  ChessApp.SoundManager = SoundManager;
})(window);
