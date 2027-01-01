/* Standard MIDI File parser (Format 0/1): tempo map, time signature, notes, CC64 pedal.
   Used for validation, bar timing and analysis. Playback itself uses the site engine. */
(function (root) {
  'use strict';
  function Reader(bytes) { this.b = bytes; this.p = 0; }
  Reader.prototype.byte = function () {
    if (this.p >= this.b.length) throw new Error('MIDIファイルが途中で終わっています。');
    return this.b[this.p++];
  };
  Reader.prototype.number = function (n) { var v = 0; while (n--) v = v * 256 + this.byte(); return v; };
  Reader.prototype.variable = function () {
    var v = 0;
    for (var i = 0; i < 4; i++) { var c = this.byte(); v = v * 128 + (c & 127); if (c < 128) return v; }
    throw new Error('MIDIファイルの可変長数値が不正です。');
  };
  Reader.prototype.take = function (n) {
    if (this.p + n > this.b.length) throw new Error('MIDIファイルの一部が欠けています。');
    var s = this.b.subarray(this.p, this.p + n); this.p += n; return s;
  };
  Reader.prototype.text = function (n) {
    var s = this.take(Math.min(n, 512));
    if (n > 512) this.take(n - 512);
    try { return new TextDecoder().decode(s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim(); }
    catch (e) { return ''; }
  };

  function parseSMF(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 14) throw new Error('.mid / .midi ファイルを選んでください。');
    if (bytes.length > 67108864) throw new Error('64MB未満のMIDIファイルを選んでください。');
    var r = new Reader(bytes);
    if (r.number(4) !== 0x4d546864) throw new Error('Standard MIDI File (.mid / .midi) ではありません。');
    var head = new Reader(r.take(r.number(4)));
    var format = head.number(2), trackCount = head.number(2), division = head.number(2);
    if (format !== 0 && format !== 1) throw new Error('MIDI Format 0 / 1 のファイルを使ってください。');
    if (!trackCount || (format === 0 && trackCount !== 1)) throw new Error('MIDIのトラック数が不正です。');
    var smpte = null;
    if (division >= 32768) {
      var fps = 256 - (division >> 8), tpf = division & 255;
      if ([24, 25, 29, 30].indexOf(fps) < 0 || !tpf) throw new Error('MIDIのフレームレートが不正です。');
      smpte = 1 / ((fps === 29 ? 30000 / 1001 : fps) * tpf);
    } else if (!division) throw new Error('MIDIの時間分解能がありません。');

    var events = [], title = '', warnings = [], maxTick = 0, tracksSeen = 0;
    while (tracksSeen < trackCount) {
      if (r.p >= bytes.length) throw new Error('MIDIトラックが欠けています。');
      var type = r.number(4), len = r.number(4), chunk = r.take(len);
      if (type !== 0x4d54726b) continue;
      var tr = new Reader(chunk), tick = 0, running = 0, ended = false;
      while (tr.p < chunk.length) {
        tick += tr.variable();
        var status = tr.byte();
        if (status >= 128) running = status < 240 ? status : 0;
        if (status === 255) {
          var meta = tr.byte(), mlen = tr.variable();
          if (meta === 47) { tr.take(mlen); ended = true; break; }
          if (meta === 3 && tracksSeen === 0 && !title) title = tr.text(mlen);
          else if (meta === 81) {
            var d = tr.take(mlen);
            if (mlen !== 3) throw new Error('MIDIのテンポ情報が不正です。');
            var mpq = (d[0] << 16) | (d[1] << 8) | d[2];
            if (!mpq) throw new Error('MIDIのテンポ情報が不正です。');
            events.push({ tick: tick, track: tracksSeen, kind: 'tempo', value: mpq });
          } else if (meta === 88) {
            var dd = tr.take(mlen);
            if (mlen >= 2) events.push({ tick: tick, track: tracksSeen, kind: 'timesig', numerator: dd[0] || 4, denominator: Math.pow(2, dd[1] || 2) });
          } else tr.take(mlen);
        } else if (status === 240 || status === 247) {
          tr.take(tr.variable());
        } else {
          if (!running) throw new Error('MIDIイベントのステータスが不正です。');
          var hi = running >> 4, d1 = status < 128 ? status : tr.byte();
          var d2 = (hi === 12 || hi === 13) ? 0 : tr.byte();
          if (d1 > 127 || d2 > 127) throw new Error('MIDIイベントのデータが不正です。');
          if (hi === 8 || hi === 9 || hi === 11) {
            events.push({ tick: tick, track: tracksSeen, kind: 'midi', status: running, key: d1, value: d2 });
          }
        }
        if (events.length > 1000000) throw new Error('イベント数が100万を超えるMIDIファイルです。');
      }
      if (!ended) warnings.push('終了マーカーのないトラックがあります。');
      maxTick = Math.max(maxTick, tick);
      tracksSeen++;
    }
    events.sort(function (a, b) { return a.tick - b.tick || a.track - b.track; });

    var notes = [], pedals = [], tempos = [], timeSigs = [];
    var open = [], pedalStart = new Array(16).fill(null);
    for (var i = 0; i < 16; i++) open.push(new Map());
    var sec = 0, lastTick = 0, secPerTick = smpte || 0.5 / division;
    var hasMelodic = events.some(function (e) { return e.kind === 'midi' && (e.status >> 4) === 9 && (e.status & 15) !== 9 && e.value > 0; });
    function closePedal(ch, at) {
      if (pedalStart[ch] !== null && at > pedalStart[ch]) pedals.push({ time: pedalStart[ch], duration: at - pedalStart[ch], channel: ch });
      pedalStart[ch] = null;
    }
    function closeAll(ch, at) {
      open[ch].forEach(function (list) { list.forEach(function (n) { n.duration = Math.max(0.001, at - n.time); }); });
      open[ch].clear();
    }
    events.forEach(function (e) {
      sec += (e.tick - lastTick) * secPerTick; lastTick = e.tick;
      if (e.kind === 'tempo') {
        tempos.push({ tick: e.tick, time: sec, microsecondsPerQuarter: e.value, bpm: 60000000 / e.value });
        if (!smpte) secPerTick = e.value / 1000000 / division;
        return;
      }
      if (e.kind === 'timesig') { timeSigs.push({ tick: e.tick, time: sec, numerator: e.numerator, denominator: e.denominator }); return; }
      var ch = e.status & 15, hi = e.status >> 4;
      if (hasMelodic && ch === 9) return;
      if (hi === 11) {
        if (e.key === 64) {
          if (e.value >= 64) { if (pedalStart[ch] === null) pedalStart[ch] = sec; }
          else closePedal(ch, sec);
        } else if (e.key === 120 || e.key === 121) closePedal(ch, sec);
        if (e.key === 120 || e.key >= 123) closeAll(ch, sec);
        return;
      }
      if (hi === 9 && e.value > 0) {
        var note = { pitch: e.key, time: sec, duration: 0, velocity: e.value / 127, channel: ch, track: e.track };
        notes.push(note);
        if (!open[ch].has(e.key)) open[ch].set(e.key, []);
        open[ch].get(e.key).push(note);
      } else {
        var list = open[ch].get(e.key);
        if (list && list.length) {
          var idx = Math.max(0, list.findIndex(function (n) { return n.track === e.track; }));
          var n0 = list.splice(idx, 1)[0];
          n0.duration = Math.max(0.001, sec - n0.time);
          if (!list.length) open[ch].delete(e.key);
        }
      }
    });
    sec += (maxTick - lastTick) * secPerTick;
    for (var c = 0; c < 16; c++) { closeAll(c, sec); closePedal(c, sec); }
    notes.sort(function (a, b) { return a.time - b.time || a.pitch - b.pitch; });
    pedals.sort(function (a, b) { return a.time - b.time; });
    if (!notes.length) throw new Error('演奏できるノートがありません。');
    var duration = notes.reduce(function (m, n) { return Math.max(m, n.time + n.duration); }, sec);

    /* Bar start times from time signature + tempo map (defaults 4/4, 120bpm). */
    var barTimes = [0];
    (function () {
      var sig = timeSigs.length ? timeSigs[0] : { numerator: 4, denominator: 4, time: 0 };
      var bpm = tempos.length && tempos[0].time <= 0.001 ? tempos[0].bpm : 120;
      var t = 0, guard = 0;
      var tempoIdx = 0, sigIdx = 0;
      while (t < duration && guard++ < 100000) {
        while (tempoIdx < tempos.length && tempos[tempoIdx].time <= t + 1e-9) { bpm = tempos[tempoIdx].bpm; tempoIdx++; }
        while (sigIdx < timeSigs.length && timeSigs[sigIdx].time <= t + 1e-9) { sig = timeSigs[sigIdx]; sigIdx++; }
        var barSec = sig.numerator * (4 / sig.denominator) * (60 / bpm);
        if (!(barSec > 0)) break;
        t += barSec;
        if (t < duration) barTimes.push(t);
      }
    })();

    return {
      format: format, trackCount: trackCount, division: division, title: title,
      notes: notes, pedals: pedals, tempos: tempos, timeSigs: timeSigs,
      duration: duration, warnings: warnings, barTimes: barTimes
    };
  }
  var api = { parseSMF: parseSMF };
  root.OfflineMidi = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
