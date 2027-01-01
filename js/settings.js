/* Offline settings: defaults, validation and persistence (pure logic, Node-testable). */
(function (root) {
  'use strict';
  var KEY = 'piano-colooooors-settings-v1';
  var DEFAULTS = {
    soundSource: 'original',        // original | fc | msx | gb | midi
    midiDeviceId: '',
    normalize: true,
    masterVolume: 0.9,
    loop: false,
    renderMode: 'auto',             // auto | low | mid | high
    fpsDebug: false,
    idleHide: true,
    idleSeconds: 5,
    idleTargets: { settings: true, controls: true, title: true, leftText: true, fps: true, cursor: true },
    autoCamera: false,
    camMode: 'sequential',          // sequential | random | excite | bar | timed
    camIntervalSec: 20,
    camTransitionSec: 2.5,
    camEasing: 'easeInOut',         // linear | easeInOut | smoothstep
    camPresets: { overhead: true, close: true, pianist: true, side: true, low: true },
    camBarCount: 4,
    camDistMin: 0.7,
    camDistMax: 1.4,
    camHeightMin: -50,
    camHeightMax: 200,
    camAngleMin: -25,
    camAngleMax: 25,
    camFov: 0,                      // 0 = preset FOV
    camResetOnStart: true,
    camManualPauseSec: 20
  };
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function clamp(v, lo, hi, fallback) {
    v = Number(v);
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  }
  function pick(v, allowed, fallback) { return allowed.indexOf(v) >= 0 ? v : fallback; }
  function bool(v, fallback) { return typeof v === 'boolean' ? v : fallback; }
  function sanitize(input) {
    var s = clone(DEFAULTS);
    if (!input || typeof input !== 'object') return s;
    s.soundSource = pick(input.soundSource, ['original', 'fc', 'msx', 'gb', 'midi'], s.soundSource);
    s.midiDeviceId = typeof input.midiDeviceId === 'string' ? input.midiDeviceId.slice(0, 200) : '';
    s.normalize = bool(input.normalize, s.normalize);
    s.masterVolume = clamp(input.masterVolume, 0, 1.2, s.masterVolume);
    s.loop = bool(input.loop, s.loop);
    s.renderMode = pick(input.renderMode, ['auto', 'low', 'mid', 'high'], s.renderMode);
    s.fpsDebug = bool(input.fpsDebug, s.fpsDebug);
    s.idleHide = bool(input.idleHide, s.idleHide);
    s.idleSeconds = clamp(input.idleSeconds, 2, 30, s.idleSeconds);
    if (input.idleTargets && typeof input.idleTargets === 'object') {
      for (var k in s.idleTargets) s.idleTargets[k] = bool(input.idleTargets[k], s.idleTargets[k]);
    }
    s.autoCamera = bool(input.autoCamera, s.autoCamera);
    s.camMode = pick(input.camMode, ['sequential', 'random', 'excite', 'bar', 'timed'], s.camMode);
    s.camIntervalSec = clamp(input.camIntervalSec, 4, 120, s.camIntervalSec);
    s.camTransitionSec = clamp(input.camTransitionSec, 0.2, 10, s.camTransitionSec);
    s.camEasing = pick(input.camEasing, ['linear', 'easeInOut', 'smoothstep'], s.camEasing);
    if (input.camPresets && typeof input.camPresets === 'object') {
      for (var p in s.camPresets) s.camPresets[p] = bool(input.camPresets[p], s.camPresets[p]);
    }
    if (!Object.keys(s.camPresets).some(function (p) { return s.camPresets[p]; })) s.camPresets.overhead = true;
    s.camBarCount = Math.round(clamp(input.camBarCount, 1, 32, s.camBarCount));
    s.camDistMin = clamp(input.camDistMin, 0.3, 2.5, s.camDistMin);
    s.camDistMax = clamp(input.camDistMax, 0.3, 2.5, s.camDistMax);
    if (s.camDistMax < s.camDistMin) s.camDistMax = s.camDistMin;
    s.camHeightMin = clamp(input.camHeightMin, -400, 800, s.camHeightMin);
    s.camHeightMax = clamp(input.camHeightMax, -400, 800, s.camHeightMax);
    if (s.camHeightMax < s.camHeightMin) s.camHeightMax = s.camHeightMin;
    s.camAngleMin = clamp(input.camAngleMin, -90, 90, s.camAngleMin);
    s.camAngleMax = clamp(input.camAngleMax, -90, 90, s.camAngleMax);
    if (s.camAngleMax < s.camAngleMin) s.camAngleMax = s.camAngleMin;
    s.camFov = clamp(input.camFov, 0, 60, s.camFov);
    s.camResetOnStart = bool(input.camResetOnStart, s.camResetOnStart);
    s.camManualPauseSec = clamp(input.camManualPauseSec, 0, 120, s.camManualPauseSec);
    return s;
  }
  function load(storage) {
    try {
      var raw = storage.getItem(KEY);
      if (!raw) return clone(DEFAULTS);
      return sanitize(JSON.parse(raw));
    } catch (e) {
      return clone(DEFAULTS);
    }
  }
  function save(storage, settings) {
    var clean = sanitize(settings);
    try { storage.setItem(KEY, JSON.stringify(clean)); } catch (e) { /* storage may be unavailable on some file:// setups */ }
    return clean;
  }
  var api = { KEY: KEY, DEFAULTS: DEFAULTS, clone: clone, sanitize: sanitize, load: load, save: save };
  root.OfflineSettings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
