/* Retro chip synths: Famicom-like, MSX-like (PSG+SCC), Game Boy-like.
   Voice stealing caps polyphony; oldest voice is released first. */
(function (root) {
  'use strict';
  function freq(pitch) { return 440 * Math.pow(2, (pitch - 69) / 12); }
  function quantize(v, steps) { return Math.round(Math.max(0, Math.min(1, v)) * (steps - 1)) / (steps - 1); }
  function dutyFor(source, channel, pitch) {
    if (source === 'gb') return [0.125, 0.25, 0.5, 0.75][Math.abs(channel) % 4];
    if (source === 'fc') return [0.125, 0.25, 0.5][Math.abs(channel) % 3];
    return 0.5;
  }
  /* Fourier coefficients for a pulse wave with the given duty cycle. */
  function pulseCoefficients(duty, harmonics) {
    var real = new Float32Array(harmonics + 1), imag = new Float32Array(harmonics + 1);
    for (var n = 1; n <= harmonics; n++) {
      imag[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * duty);
      real[n] = (2 / (n * Math.PI)) * (1 - Math.cos(n * Math.PI * duty)) * 0.5;
    }
    return { real: real, imag: imag };
  }
  /* 15-bit LFSR noise (Game Boy style), deterministic for tests. */
  function lfsrNoise(length, seed) {
    var out = new Float32Array(length);
    var reg = (seed || 0x7fff) & 0x7fff;
    for (var i = 0; i < length; i++) {
      var bit = ((reg & 1) ^ ((reg >> 1) & 1)) & 1;
      reg = (reg >> 1) | (bit << 14);
      out[i] = (reg & 1) ? 0.8 : -0.8;
    }
    return out;
  }
  function whiteNoise(length, seed) {
    var out = new Float32Array(length), s = seed || 22222;
    for (var i = 0; i < length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      out[i] = (s / 0x40000000) - 1;
    }
    return out;
  }

  function RetroSynth() {
    this.ctx = null; this.destination = null; this.voices = [];
    this.maxVoices = 32; this.waves = {}; this.noiseBuffers = {};
  }
  RetroSynth.prototype.ensure = function (ctx, destination) {
    if (this.ctx === ctx) { this.destination = destination; return this; }
    this.ctx = ctx; this.destination = destination; this.waves = {}; this.noiseBuffers = {};
    return this;
  };
  RetroSynth.prototype.wave = function (kind, duty) {
    var key = kind + ':' + duty;
    if (this.waves[key]) return this.waves[key];
    var coef;
    if (kind === 'scc') {
      /* SCC-like wavetable: bright, hollow harmonics. */
      coef = { real: new Float32Array(17), imag: new Float32Array(17) };
      var amps = [0, 1, 0.55, 0.12, 0.38, 0.05, 0.22, 0.03, 0.14, 0, 0.08, 0, 0.05, 0, 0.03, 0, 0.02];
      for (var n = 1; n <= 16; n++) coef.imag[n] = amps[n];
    } else if (kind === 'gbwave') {
      /* 4-bit wave channel approximation: quantized sine harmonics. */
      coef = { real: new Float32Array(9), imag: new Float32Array(9) };
      coef.imag[1] = 1; coef.imag[3] = 0.18; coef.imag[5] = 0.07;
    } else {
      coef = pulseCoefficients(duty, 24);
    }
    this.waves[key] = this.ctx.createPeriodicWave(coef.real, coef.imag, { disableNormalization: false });
    return this.waves[key];
  };
  RetroSynth.prototype.noiseBuffer = function (kind) {
    if (this.noiseBuffers[kind]) return this.noiseBuffers[kind];
    var len = this.ctx.sampleRate;
    var buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    buf.copyToChannel(kind === 'lfsr' ? lfsrNoise(len, 0x7fff) : whiteNoise(len, 98765), 0);
    this.noiseBuffers[kind] = buf;
    return buf;
  };
  RetroSynth.prototype.prune = function (now) {
    this.voices = this.voices.filter(function (v) { return v.end > now; });
    while (this.voices.length >= this.maxVoices) {
      var oldest = this.voices.shift();
      oldest.stop(now);
    }
  };
  /* note: {pitch, velocity 0..1, channel, time (ctx time), duration (sec)} */
  RetroSynth.prototype.noteOn = function (source, note) {
    if (!this.ctx || !this.destination) return null;
    var ctx = this.ctx, t = Math.max(note.time, ctx.currentTime);
    var dur = Math.max(0.03, note.duration);
    this.prune(t);
    var gain = ctx.createGain();
    var out = gain;
    if (source === 'gb' && ctx.createStereoPanner) {
      var pan = ctx.createStereoPanner();
      pan.pan.value = ((note.channel % 4) - 1.5) / 2.5;   // GB-like hard-ish panning
      gain.connect(pan); out = pan;
    }
    out.connect(this.destination);
    var nodes = [];
    var isDrum = note.channel === 9;
    var peak, sustain;
    if (source === 'fc') {
      peak = 0.05 + 0.30 * quantize(note.velocity, 16);
      sustain = peak * 0.55;
    } else if (source === 'msx') {
      peak = 0.04 + 0.28 * quantize(note.velocity, 15);
      sustain = peak * 0.7;
    } else {
      peak = 0.04 + 0.26 * quantize(note.velocity, 16);
      sustain = peak * 0.65;
    }
    var g = gain.gain;
    g.setValueAtTime(0, t);
    g.linearRampToValueAtTime(peak, t + 0.003);
    if (source === 'msx') {
      /* 15-step envelope decay toward sustain. */
      var steps = 8, decayTime = Math.min(0.5, dur * 0.6);
      for (var i = 1; i <= steps; i++) {
        var v = peak + (sustain - peak) * (i / steps);
        g.setValueAtTime(quantize(v / Math.max(peak, 1e-6), 15) * peak, t + decayTime * i / steps);
      }
    } else {
      g.exponentialRampToValueAtTime(Math.max(sustain, 0.0001), t + Math.min(0.35, dur * 0.5));
    }
    g.setValueAtTime(sustain, Math.max(t + 0.01, t + dur - 0.01));
    g.exponentialRampToValueAtTime(0.0001, t + dur + (source === 'fc' ? 0.05 : 0.08));

    function osc(type, wave, frequency, detune) {
      var o = ctx.createOscillator();
      if (wave) o.setPeriodicWave(wave); else o.type = type;
      o.frequency.value = frequency;
      if (detune) o.detune.value = detune;
      o.connect(gain); o.start(t); o.stop(t + dur + 0.15);
      nodes.push(o);
      return o;
    }
    if (isDrum) {
      var src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer(source === 'gb' ? 'lfsr' : 'white');
      src.loop = true;
      var filter = ctx.createBiquadFilter();
      filter.type = note.pitch < 45 ? 'lowpass' : 'highpass';
      filter.frequency.value = note.pitch < 45 ? 900 : 5000;
      src.connect(filter); filter.connect(gain);
      src.start(t); src.stop(t + Math.min(dur, 0.35) + 0.1);
      nodes.push(src);
    } else if (source === 'fc') {
      if (note.pitch < 48) osc('triangle', null, freq(note.pitch));
      else osc(null, this.wave('pulse', dutyFor(source, note.channel, note.pitch)), freq(note.pitch));
    } else if (source === 'msx') {
      osc('square', null, freq(note.pitch));
      var sccGain = ctx.createGain(); sccGain.gain.value = 0.55;
      var o2 = ctx.createOscillator();
      o2.setPeriodicWave(this.wave('scc', 0.5));
      o2.frequency.value = freq(note.pitch);
      o2.connect(sccGain); sccGain.connect(gain);
      o2.start(t); o2.stop(t + dur + 0.15);
      nodes.push(o2);
    } else { /* gb */
      if (note.pitch < 48) osc(null, this.wave('gbwave', 0.5), freq(note.pitch));
      else osc(null, this.wave('pulse', dutyFor(source, note.channel, note.pitch)), freq(note.pitch));
    }
    var voice = {
      end: t + dur + 0.15, pitch: note.pitch, channel: note.channel,
      stop: function (at) {
        try {
          g.cancelScheduledValues(at);
          g.setTargetAtTime(0, at, 0.012);
          nodes.forEach(function (n) { try { n.stop(at + 0.06); } catch (e) {} });
        } catch (e) {}
        this.end = Math.min(this.end, at + 0.06);
      }
    };
    this.voices.push(voice);
    return voice;
  };
  RetroSynth.prototype.stopAll = function () {
    if (!this.ctx) return;
    var now = this.ctx.currentTime;
    this.voices.forEach(function (v) { v.stop(now); });
    this.voices = [];
  };
  RetroSynth.prototype.activeCount = function (now) {
    var t = now == null && this.ctx ? this.ctx.currentTime : now || 0;
    return this.voices.filter(function (v) { return v.end > t; }).length;
  };

  var api = {
    freq: freq, quantize: quantize, dutyFor: dutyFor,
    pulseCoefficients: pulseCoefficients, lfsrNoise: lfsrNoise, whiteNoise: whiteNoise,
    RetroSynth: RetroSynth
  };
  root.OfflineRetro = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
