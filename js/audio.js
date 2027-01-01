/* Master bus: normalize gain -> master volume -> limiter (DynamicsCompressor).
   Peak estimation uses the site engine's velocity-to-level formula. */
(function (root) {
  'use strict';
  function levelOf(velocity) { return 0.012 + 0.72 * Math.pow(Math.max(0, Math.min(1, velocity)), 1.48); }
  function effectiveEnd(note, pedalsByChannel) {
    var end = note.time + note.duration;
    var list = pedalsByChannel[note.channel] || [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.time <= end && end <= p.time + p.duration) end = Math.max(end, p.time + p.duration);
      if (p.time > end) break;
    }
    return end;
  }
  function analyze(notes, pedals) {
    var byCh = {};
    (pedals || []).forEach(function (p) { (byCh[p.channel] = byCh[p.channel] || []).push(p); });
    Object.keys(byCh).forEach(function (k) { byCh[k].sort(function (a, b) { return a.time - b.time; }); });
    var items = notes.map(function (n) {
      return {
        time: n.time, end: effectiveEnd(n, byCh), level: levelOf(n.velocity),
        tau: n.pitch < 45 ? 2.8 : n.pitch < 65 ? 1.9 : n.pitch < 85 ? 1.2 : 0.7
      };
    }).sort(function (a, b) { return a.time - b.time; });
    var peak = 0, maxPoly = 0, active = [], velSum = 0;
    notes.forEach(function (n) { velSum += n.velocity; });
    for (var i = 0; i < items.length; i++) {
      var it = items[i], sum = 0;
      active = active.filter(function (a) { return a.end + a.tau * 3 > it.time; });
      for (var j = 0; j < active.length; j++) {
        var a = active[j];
        var rel = it.time <= a.end ? 1 : Math.exp(-(it.time - a.end) / (a.tau * 0.35));
        sum += a.level * Math.exp(-(it.time - a.time) / a.tau) * rel;
      }
      sum += it.level;
      /* Incoherent summation: scale the stacked estimate so dense chords
         are tamed without making normal playing inaudible. */
      var est = sum * 0.62 + it.level * 0.38;
      if (est > peak) peak = est;
      active.push(it);
      if (active.length > maxPoly) maxPoly = active.length;
    }
    var target = 0.89;
    var gain = peak > 0 ? Math.min(1.8, Math.max(0.03, target / peak)) : 1;
    return {
      peak: peak, gain: gain, maxPoly: maxPoly,
      meanVelocity: notes.length ? velSum / notes.length : 0,
      noteCount: notes.length
    };
  }

  function MasterBus() {
    this.ctx = null; this.originalInput = null; this.chipInput = null;
    this.originalMute = null; this.normGain = null; this.masterGain = null; this.limiter = null;
    this.normalizeOn = true; this.analysisGain = 1; this.masterVolume = 0.9; this.originalMuted = false;
  }
  MasterBus.prototype.ensure = function (ctx) {
    if (this.ctx === ctx) return this;
    this.ctx = ctx;
    this.originalMute = ctx.createGain();
    this.chipInput = ctx.createGain();
    this.normGain = ctx.createGain();
    this.masterGain = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.12;
    this.originalInput = this.originalMute;
    this.originalMute.connect(this.normGain);
    this.chipInput.connect(this.normGain);
    this.normGain.connect(this.masterGain);
    this.masterGain.connect(this.limiter);
    this.limiter.connect(ctx.destination);
    this.apply(0);
    return this;
  };
  MasterBus.prototype.apply = function (rampSec) {
    if (!this.ctx) return;
    var t = this.ctx.currentTime, r = rampSec == null ? 0.03 : rampSec;
    var set = function (param, value) {
      param.cancelScheduledValues(t);
      param.setTargetAtTime(value, t, Math.max(0.005, r / 3));
    };
    set(this.normGain.gain, this.normalizeOn ? this.analysisGain : 1);
    set(this.masterGain.gain, this.masterVolume);
    set(this.originalMute.gain, this.originalMuted ? 0 : 1);
  };
  MasterBus.prototype.setNormalize = function (on, gain) {
    this.normalizeOn = !!on;
    if (Number.isFinite(gain)) this.analysisGain = gain;
    this.apply();
  };
  MasterBus.prototype.setMasterVolume = function (v) { this.masterVolume = v; this.apply(); };
  MasterBus.prototype.setOriginalMuted = function (muted) { this.originalMuted = !!muted; this.apply(0.015); };

  var api = { levelOf: levelOf, analyze: analyze, MasterBus: MasterBus };
  root.OfflineAudio = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
