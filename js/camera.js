/* Auto-camera logic: easings, preset choice, excitement, shot transform. */
(function (root) {
  'use strict';
  var PRESETS = ['overhead', 'close', 'pianist', 'side', 'low'];
  var EASINGS = {
    linear: function (t) { return t; },
    easeInOut: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    smoothstep: function (t) { return t * t * (3 - 2 * t); }
  };
  function enabledPresets(settings) {
    var list = PRESETS.filter(function (p) { return settings.camPresets[p]; });
    return list.length ? list : ['overhead'];
  }
  function nextPreset(mode, list, current, excitementValue, randomValue) {
    if (!list.length) return current;
    if (mode === 'random') {
      var idx = Math.floor((randomValue == null ? Math.random() : randomValue) * list.length) % list.length;
      if (list.length > 1 && list[idx] === current) idx = (idx + 1) % list.length;
      return list[idx];
    }
    if (mode === 'excite') {
      var e = Math.max(0, Math.min(1, excitementValue || 0));
      /* Calm: overhead/pianist side of the list. Excited: close/low side. */
      var pos = Math.round(e * (list.length - 1));
      return list[pos] === current && list.length > 1 ? list[(pos + 1) % list.length] : list[pos];
    }
    var i = list.indexOf(current);
    return list[(i + 1) % list.length];
  }
  /* Note density + mean velocity in [from,to) mapped to 0..1. */
  function excitement(notes, from, to) {
    if (!notes || !notes.length || to <= from) return 0;
    var lo = 0, hi = notes.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (notes[mid].time < from) lo = mid + 1; else hi = mid; }
    var count = 0, vel = 0;
    for (var i = lo; i < notes.length && notes[i].time < to; i++) { count++; vel += notes[i].velocity; }
    if (!count) return 0;
    var density = count / (to - from);            // notes per second
    var meanVel = vel / count;
    return Math.max(0, Math.min(1, density / 14 * 0.65 + meanVel * 0.55));
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  /* Apply distance/height/angle/FOV ranges to a plain shot {position,target,fov}.
     excitementValue 0..1 interpolates inside the ranges; otherwise the neutral
     value (distance 1, height 0, angle 0) clamped into the range is used. */
  function transformShot(shot, settings, excitementValue, useExcitement) {
    var e = useExcitement ? clamp(excitementValue || 0, 0, 1) : null;
    var dist = e === null ? clamp(1, settings.camDistMin, settings.camDistMax)
      : settings.camDistMax + (settings.camDistMin - settings.camDistMax) * e;
    var height = e === null ? clamp(0, settings.camHeightMin, settings.camHeightMax)
      : settings.camHeightMax + (settings.camHeightMin - settings.camHeightMax) * e;
    var angleDeg = e === null ? clamp(0, settings.camAngleMin, settings.camAngleMax)
      : settings.camAngleMin + (settings.camAngleMax - settings.camAngleMin) * e;
    var p = shot.position, t = shot.target;
    var dx = (p.x - t.x) * dist, dy = (p.y - t.y) * dist, dz = (p.z - t.z) * dist;
    var a = angleDeg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    return {
      position: { x: t.x + dx * cos + dz * sin, y: t.y + dy + height, z: t.z - dx * sin + dz * cos },
      target: { x: t.x, y: t.y, z: t.z },
      fov: settings.camFov > 0 ? settings.camFov : shot.fov,
      dist: dist, height: height, angleDeg: angleDeg
    };
  }
  function interpolateShot(a, b, t, easingName) {
    var e = (EASINGS[easingName] || EASINGS.easeInOut)(clamp(t, 0, 1));
    function mix(x, y) { return x + (y - x) * e; }
    return {
      position: { x: mix(a.position.x, b.position.x), y: mix(a.position.y, b.position.y), z: mix(a.position.z, b.position.z) },
      target: { x: mix(a.target.x, b.target.x), y: mix(a.target.y, b.target.y), z: mix(a.target.z, b.target.z) },
      fov: mix(a.fov, b.fov)
    };
  }
  /* Render-mode auto stepping with hysteresis. Returns next level index
     0=low 1=mid 2=high given sustained FPS observations. */
  function autoRenderStep(level, fpsAvg, secondsAtLevel) {
    if (fpsAvg < 55 && secondsAtLevel >= 3 && level > 0) return level - 1;
    if (fpsAvg >= 58 && secondsAtLevel >= 8 && level < 2) return level + 1;
    return level;
  }
  var api = {
    PRESETS: PRESETS, EASINGS: EASINGS, enabledPresets: enabledPresets,
    nextPreset: nextPreset, excitement: excitement, transformShot: transformShot,
    interpolateShot: interpolateShot, autoRenderStep: autoRenderStep
  };
  root.OfflineCamera = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
