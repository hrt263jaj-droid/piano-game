/* Offline layer: embedded-asset shim, settings UI, alternate sound sources,
   normalize/limiter wiring, render modes, idle UI, auto camera, loop. */
(function () {
  'use strict';
  var Settings = window.OfflineSettings, Midi = window.OfflineMidi;
  var AudioLib = window.OfflineAudio, Retro = window.OfflineRetro;
  var CameraLib = window.OfflineCamera, MidiDevLib = window.OfflineMidiDevice;
  var settings = Settings.load(window.localStorage);
  var bus = new AudioLib.MasterBus();
  var synth = new Retro.RetroSynth();
  var midiDevice = new MidiDevLib.MidiDevice();
  bus.normalizeOn = settings.normalize;
  bus.masterVolume = settings.masterVolume;
  window.OfflineOriginal.setSource(settings.soundSource);

  /* ---------- embedded assets (file:// fetch shim) ---------- */
  window.__embedded = window.__embedded || {};
  var embeddedPromises = {}, blobUrls = {};
  function normalizePath(url) {
    var s = String(url && url.href ? url.href : url);
    s = s.split('?')[0].split('#')[0];
    var prefixes = ['music/', 'models/', 'assets/', 'licenses/'];
    for (var i = 0; i < prefixes.length; i++) {
      var idx = s.indexOf(prefixes[i]);
      if (idx >= 0) return decodeURIComponent(s.slice(idx));
    }
    if (s.endsWith('credits.html')) return 'credits.html';
    return s.replace(/^\.?\//, '');
  }
  function decodeBase64(b64) {
    var bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 32768) {
      var end = Math.min(i + 32768, bin.length);
      for (var j = i; j < end; j++) bytes[j] = bin.charCodeAt(j);
    }
    return bytes;
  }
  function loadEmbedded(path) {
    if (window.__embedded[path]) return Promise.resolve(decodeBase64(window.__embedded[path]));
    if (embeddedPromises[path]) return embeddedPromises[path];
    var file = (window.__embeddedManifest || {})[path];
    if (!file) return Promise.reject(new Error('offline asset not found: ' + path));
    embeddedPromises[path] = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'assets/embedded/' + file;
      script.onload = function () {
        script.remove();
        if (window.__embedded[path]) resolve(decodeBase64(window.__embedded[path]));
        else reject(new Error('offline asset failed to register: ' + path));
      };
      script.onerror = function () { script.remove(); reject(new Error('offline asset load failed: ' + path)); };
      document.head.appendChild(script);
    });
    return embeddedPromises[path];
  }
  window.__offlineAssetBytes = loadEmbedded;
  window.__offlineAssetURL = function (path) {
    if (blobUrls[path]) return Promise.resolve(blobUrls[path]);
    return loadEmbedded(path).then(function (bytes) {
      var type = path.endsWith('.webp') ? 'image/webp' : 'application/octet-stream';
      blobUrls[path] = URL.createObjectURL(new Blob([bytes], { type: type }));
      return blobUrls[path];
    });
  };
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || String(input);
    var path = normalizePath(url);
    var signal = init && init.signal;
    if (!(window.__embeddedManifest || {})[path]) {
      /* Offline build: never touch the network. Unknown paths are a clean 404. */
      return Promise.resolve({
        ok: false, status: 404, statusText: 'Not Found (offline)', body: null,
        arrayBuffer: function () { return Promise.resolve(new ArrayBuffer(0)); },
        json: function () { return Promise.reject(new Error('offline 404: ' + path)); },
        text: function () { return Promise.resolve(''); }
      });
    }
    if (signal && signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    return loadEmbedded(path).then(function (bytes) {
      if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
      return {
        ok: true, status: 200, statusText: 'OK', body: {},
        arrayBuffer: function () { return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); },
        json: function () { return Promise.resolve(JSON.parse(new TextDecoder().decode(bytes))); },
        text: function () { return Promise.resolve(new TextDecoder().decode(bytes)); }
      };
    });
  };
  window.__offlineWorkerURL = function () {
    if (!blobUrls.worker) {
      blobUrls.worker = URL.createObjectURL(new Blob([window.__plannerWorkerCode || ''], { type: 'text/javascript' }));
    }
    return blobUrls.worker;
  };
  var chunksPromise = null;
  window.__offlineChunks = function () {
    if (chunksPromise) return chunksPromise;
    window.__chunks = window.__chunks || {};
    function loadScript(src) {
      return new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = src; s.onload = resolve; s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    chunksPromise = loadScript('js/band.js')
      .then(function () { return loadScript('js/session.js'); })
      .then(function () { return loadScript('js/deck.js'); })
      .then(function () {
        return [{ Session: window.__chunks.session.Session }, { Deck: window.__chunks.deck.Deck }];
      });
    return chunksPromise;
  };

  /* ---------- hooks used by patched app.js ---------- */
  window.__offlineMasterInput = function (ctx) {
    bus.ensure(ctx);
    bus.setOriginalMuted(!window.OfflineOriginal.originalAudible());
    return bus.originalInput;
  };
  window.__offlineSkipSamples = function () { return window.OfflineOriginal.skipSamples(); };
  window.__offlineIdleMs = function () { return settings.idleHide ? settings.idleSeconds * 1000 : 3600000; };
  window.__offlineOriginalQuiet = function () {
    return settings.idleHide && (settings.idleTargets.controls || settings.idleTargets.cursor);
  };
  window.__offlineGlowScale = 1;
  window.__offlineRenderLevel = 1;

  function hooks() { return window.__piano || null; }

  /* ---------- state ---------- */
  var state = {
    lastPiece: null, lastMetaKey: '', meta: null, metaOffset: 0,
    analysis: null, wasPlaying: false, endedAt: 0,
    schedCursor: 0, pedalCursor: 0, schedReset: true, lastScoreTime: -1,
    pedalsByChannel: {}, liveMode: false,
    fpsEma: 60, frameMsEma: 16.7, lastFrameAt: 0, levelSince: performance.now(),
    renderLevel: settings.renderMode === 'low' ? 0 : settings.renderMode === 'high' ? 2 : 1,
    idleTimer: 0, idleHidden: false, settingsOpen: false,
    camLastShot: null, camFromShot: null, camTransitionStart: 0, camTransitionDur: 0,
    camNextAt: 0, camManualPauseUntil: 0, camLastView: null, camLastShotName: null,
    camBarIndex: 0, uiReady: false
  };
  var LEVEL_NAMES = ['low', 'mid', 'high'];
  var DPR_CAPS = [1.0, 1.5, 2.0];
  window.__offlineDpr = function (dpr) { return Math.min(dpr || 1, DPR_CAPS[state.renderLevel]); };

  function save() { settings = Settings.save(window.localStorage, settings); }
  function toast(message) {
    var note = document.querySelector('#note');
    if (note) {
      note.textContent = message;
      note.classList.add('show');
      clearTimeout(toast.timer);
      toast.timer = setTimeout(function () { note.classList.remove('show'); }, 5200);
    }
  }

  /* ---------- alternate-source scheduler ---------- */
  function stopAlternate() {
    synth.stopAll();
    midiDevice.allNotesOff();
    state.schedReset = true;
  }
  function binarySearchNotes(notes, time) {
    var lo = 0, hi = notes.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (notes[mid].time < time) lo = mid + 1; else hi = mid; }
    return lo;
  }
  function effectiveDuration(note) {
    var end = note.time + note.duration;
    var list = state.pedalsByChannel[note.channel] || [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.time <= end && end <= p.time + p.duration) end = Math.max(end, p.time + p.duration);
      if (p.time > end) break;
    }
    return Math.max(0.03, end - note.time);
  }
  function scheduleAlternate() {
    var h = hooks();
    if (!h || settings.soundSource === 'original' || state.liveMode) return;
    var piece = h.piece, player = h.player;
    if (!piece || !h.playing || !player || !player.context) return;
    try { if (!player.playing) return; } catch (e) { return; }
    var ctx = player.context, score = piece.score, notes = score.notes;
    var now = player.time, rate = player.rate || 1;
    if (state.schedReset || now < state.lastScoreTime - 0.4 || now > state.lastScoreTime + 1.5) {
      synth.stopAll(); midiDevice.allNotesOff();
      state.schedCursor = binarySearchNotes(notes, now - 0.02);
      state.pedalCursor = binarySearchNotes(score.pedals, now - 0.02);
      state.schedReset = false;
      if (settings.soundSource === 'midi') {
        score.pedals.forEach(function (p) {
          if (p.time <= now && now <= p.time + p.duration) midiDevice.pedal(p.channel, true);
        });
      }
    }
    state.lastScoreTime = now;
    var horizon = now + 0.4;
    if (settings.soundSource === 'midi') {
      while (state.pedalCursor < score.pedals.length && score.pedals[state.pedalCursor].time < horizon) {
        var p = score.pedals[state.pedalCursor++];
        var pTs = performance.now() + Math.max(0, (p.time - now) / rate * 1000);
        midiDevice.pedal(p.channel, true, pTs);
        midiDevice.pedal(p.channel, false, pTs + p.duration / rate * 1000);
      }
      while (state.schedCursor < notes.length && notes[state.schedCursor].time < horizon) {
        var n = notes[state.schedCursor++];
        var ts = performance.now() + Math.max(0, (n.time - now) / rate * 1000);
        midiDevice.noteOn(n.channel, n.pitch, n.velocity, ts);
        midiDevice.noteOff(n.channel, n.pitch, ts + Math.max(0.03, n.duration) / rate * 1000);
      }
    } else {
      bus.ensure(ctx);
      synth.ensure(ctx, bus.chipInput);
      while (state.schedCursor < notes.length && notes[state.schedCursor].time < horizon) {
        var note = notes[state.schedCursor++];
        synth.noteOn(settings.soundSource, {
          pitch: note.pitch, velocity: note.velocity, channel: note.channel,
          time: ctx.currentTime + Math.max(0, (note.time - now) / rate),
          duration: effectiveDuration(note) / rate
        });
      }
    }
  }
  setInterval(scheduleAlternate, 50);

  /* ---------- piece change: analysis + metadata ---------- */
  function onPieceChange(piece, metaInfo) {
    state.analysis = AudioLib.analyze(piece.score.notes, piece.score.pedals);
    bus.setNormalize(settings.normalize, state.analysis.gain);
    state.pedalsByChannel = {};
    piece.score.pedals.forEach(function (p) {
      (state.pedalsByChannel[p.channel] = state.pedalsByChannel[p.channel] || []).push(p);
    });
    stopAlternate();
    state.meta = null; state.metaOffset = 0; state.camBarIndex = 0;
    var key = metaInfo && metaInfo.id ? metaInfo.id : '';
    if (key && key.indexOf('file:') !== 0) {
      loadEmbedded('music/classics/' + key + '.mid').then(function (bytes) {
        try {
          var meta = Midi.parseSMF(bytes);
          if (state.lastPiece === piece) {
            state.meta = meta;
            state.metaOffset = (piece.score.notes[0] ? piece.score.notes[0].time : 0) -
              (meta.notes[0] ? meta.notes[0].time : 0);
          }
        } catch (e) { /* bar mode falls back to interval timing */ }
      }).catch(function () {});
    } else if (state.pendingMeta) {
      state.meta = state.pendingMeta;
      state.metaOffset = (piece.score.notes[0] ? piece.score.notes[0].time : 0) -
        (state.meta.notes[0] ? state.meta.notes[0].time : 0);
      state.pendingMeta = null;
    }
    if (settings.autoCamera && settings.camResetOnStart) {
      var list = CameraLib.enabledPresets(settings);
      var h = hooks();
      if (h) { h.setShot(list[0]); state.camFromShot = null; }
      state.camNextAt = performance.now() + settings.camIntervalSec * 1000;
    }
    updateAnalysisReadout();
  }

  /* ---------- render mode ---------- */
  function applyRenderLevel(level, force) {
    level = Math.max(0, Math.min(2, level));
    if (level === state.renderLevel && !force) return;
    state.renderLevel = level;
    state.levelSince = performance.now();
    window.__offlineRenderLevel = level;
    window.__offlineGlowScale = level === 0 ? 0 : level === 1 ? 0.5 : 1;
    var h = hooks();
    if (h && h.scaler) {
      var nk = h.scaler;
      if (level === 0) { nk.ceiling = 0; nk.tier = 0; }
      else if (level === 1) { nk.ceiling = 5; nk.tier = Math.min(Math.max(nk.tier, 3), 5); }
      else { nk.ceiling = nk.tiers.length - 1; nk.tier = Math.max(nk.tier, 7); }
      if (nk.retry) { var tier = nk.tier, ceiling = nk.ceiling; nk.retry(); nk.tier = tier; nk.ceiling = ceiling; }
    }
    if (h && h.renderer && h.renderer.casters) {
      h.renderer.casters.forEach(function (c) { c.copy.visible = level > 0; });
    }
    if (h && h.resize) h.resize();
    updateFpsReadout();
  }
  function applyRenderMode() {
    if (settings.renderMode === 'auto') applyRenderLevel(state.renderLevel, true);
    else applyRenderLevel(LEVEL_NAMES.indexOf(settings.renderMode), true);
  }

  /* ---------- camera ---------- */
  window.__offlineCameraTransform = function (shot) {
    var h = hooks();
    var plain = {
      position: { x: shot.position.x, y: shot.position.y, z: shot.position.z },
      target: { x: shot.target.x, y: shot.target.y, z: shot.target.z },
      fov: shot.fov
    };
    var excitementValue = 0, useExcitement = settings.autoCamera && settings.camMode === 'excite';
    if (useExcitement && h && h.piece) {
      var nowMs = performance.now();
      if (!state.camExcitementAt || nowMs - state.camExcitementAt > 250) {
        state.camExcitementAt = nowMs;
        state.camExcitement = CameraLib.excitement(h.piece.score.notes, h.time, h.time + 6);
      }
      excitementValue = state.camExcitement || 0;
    }
    var transformed = CameraLib.transformShot(plain, settings, excitementValue, useExcitement);
    var result = transformed;
    if (state.camFromShot && state.camTransitionDur > 0) {
      var t = (performance.now() - state.camTransitionStart) / (state.camTransitionDur * 1000);
      if (t >= 1) state.camFromShot = null;
      else result = CameraLib.interpolateShot(state.camFromShot, transformed, t, settings.camEasing);
    }
    state.camLastShot = result;
    /* Mutate the shot object the engine handed us (Vector3-like fields). */
    shot.position.x = result.position.x; shot.position.y = result.position.y; shot.position.z = result.position.z;
    shot.target.x = result.target.x; shot.target.y = result.target.y; shot.target.z = result.target.z;
    if (shot.focus) { /* keep original focus point */ }
    shot.fov = result.fov;
    return shot;
  };
  function beginCameraTransition(durationSec) {
    if (state.camLastShot) {
      state.camFromShot = JSON.parse(JSON.stringify(state.camLastShot));
      state.camTransitionStart = performance.now();
      state.camTransitionDur = Math.max(0.05, durationSec);
    }
  }
  function autoCameraStep(now) {
    var h = hooks();
    if (!h || !settings.autoCamera) return;
    var playing = h.playing && h.piece;
    if (!playing && !state.liveMode) return;
    if (now < state.camManualPauseUntil) return;
    if (!state.camNextAt) state.camNextAt = now + settings.camIntervalSec * 1000;
    var list = CameraLib.enabledPresets(settings);
    var current = h.shotName;
    if (settings.camMode === 'bar') {
      if (!state.meta || !h.piece) {
        if (now < state.camNextAt) return;
      } else {
        var bars = state.meta.barTimes;
        var scoreBarTime = h.time - state.metaOffset;
        var idx = binarySearchNotes(bars.map(function (t) { return { time: t }; }), scoreBarTime);
        if (idx - state.camBarIndex < settings.camBarCount) return;
        state.camBarIndex = idx;
      }
    } else if (now < state.camNextAt) return;
    if (settings.camMode === 'sequential' && h.piece) {
      /* Wait for a phrase gap near the interval, like the original drift. */
      var notes = h.piece.score.notes;
      var i = binarySearchNotes(notes, h.time);
      var nextOnset = i < notes.length ? notes[i].time : Infinity;
      var prevOnset = i > 0 ? notes[i - 1].time : 0;
      var gap = nextOnset - Math.max(h.time, prevOnset);
      if (gap < 0.3 && now < state.camNextAt + settings.camIntervalSec * 500) {
        state.camNextAt = now + 400;
        return;
      }
    }
    var excitementValue = h.piece ? CameraLib.excitement(h.piece.score.notes, h.time, h.time + 6) : 0;
    var next = CameraLib.nextPreset(settings.camMode, list, current, excitementValue);
    var transition = settings.camTransitionSec;
    if (settings.camMode === 'excite') transition = transition / (0.6 + excitementValue);
    beginCameraTransition(transition);
    h.setShot(next);
    state.camLastShotName = next;
    var interval = settings.camIntervalSec;
    if (settings.camMode === 'excite') interval = Math.max(4, interval * (1.4 - excitementValue));
    state.camNextAt = now + interval * 1000;
  }

  /* ---------- idle UI ---------- */
  function idleElements() {
    var map = {
      settings: document.querySelector('#offline-settings-button'),
      controls: document.querySelector('#bar'),
      title: document.querySelector('#card'),
      leftText: document.querySelector('#now'),
      fps: document.querySelector('#offline-fps')
    };
    return map;
  }
  function setIdleHidden(hidden) {
    state.idleHidden = hidden;
    var els = idleElements();
    Object.keys(els).forEach(function (key) {
      if (els[key]) els[key].classList.toggle('offline-idle-hidden', hidden && settings.idleTargets[key]);
    });
    document.body.classList.toggle('offline-cursor-hidden', hidden && settings.idleTargets.cursor);
  }
  function resetIdle() {
    setIdleHidden(false);
    clearTimeout(state.idleTimer);
    if (!settings.idleHide) return;
    state.idleTimer = setTimeout(function () {
      var h = hooks();
      var browsing = document.body.classList.contains('browsing');
      if (state.settingsOpen || browsing || !(h && (h.playing || state.liveMode))) {
        resetIdle();
        return;
      }
      setIdleHidden(true);
    }, settings.idleSeconds * 1000);
  }
  ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (type) {
    window.addEventListener(type, function () { resetIdle(); }, { passive: true });
  });

  /* ---------- settings UI ---------- */
  var panel, fpsEl, analysisEl, midiStatusEl, midiSelectEl;
  function el(html) {
    var div = document.createElement('div');
    div.innerHTML = html;
    return div.firstElementChild;
  }
  function field(label, controlHtml, hint) {
    return '<label class="of-field"><span>' + label + '</span>' + controlHtml +
      (hint ? '<small>' + hint + '</small>' : '') + '</label>';
  }
  function range(key, min, max, step) {
    return '<input type="range" data-key="' + key + '" min="' + min + '" max="' + max + '" step="' + step + '">' +
      '<output data-out="' + key + '"></output>';
  }
  function check(key) { return '<input type="checkbox" data-key="' + key + '">'; }
  function select(key, options) {
    return '<select data-key="' + key + '">' + options.map(function (o) {
      return '<option value="' + o[0] + '">' + o[1] + '</option>';
    }).join('') + '</select>';
  }
  function buildUI() {
    if (state.uiReady || !document.querySelector('#bar')) return;
    state.uiReady = true;
    var button = el('<button id="offline-settings-button" type="button" aria-label="設定" title="設定">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.5A3.5 3.5 0 1 0 12 15.5 3.5 3.5 0 1 0 12 8.5Zm9 5.2 2 1.6-2 3.4-2.4-1a8 8 0 0 1-1.7 1L16.5 21h-4l-.4-2.3a8 8 0 0 1-1.7-1l-2.4 1-2-3.4 2-1.6a8 8 0 0 1 0-2L6 10.1l2-3.4 2.4 1a8 8 0 0 1 1.7-1L12.5 4.4h4l.4 2.3a8 8 0 0 1 1.7 1l2.4-1 2 3.4-2 1.6a8 8 0 0 1 0 2Z" transform="scale(.92) translate(1 1)"/></svg></button>');
    document.body.appendChild(button);
    fpsEl = el('<div id="offline-fps" hidden></div>');
    document.body.appendChild(fpsEl);

    /* Stop button beside the original play/pause. */
    var play = document.querySelector('#play');
    if (play && !document.querySelector('#offline-stop')) {
      var stop = el('<button id="offline-stop" class="icon" type="button" aria-label="停止" title="停止">' +
        '<svg viewBox="0 0 24 24"><path d="M7 7h10v10H7z"/></svg></button>');
      play.after(stop);
      stop.addEventListener('click', function () {
        var h = hooks();
        if (h) h.stop();
        stopAlternate();
      });
    }

    panel = el('<section id="offline-settings" aria-label="設定" hidden>' +
      '<header><h2>設定</h2><button type="button" id="offline-settings-close" aria-label="閉じる">×</button></header>' +
      '<div class="of-body">' +
      '<h3>音源</h3>' +
      field('音源', select('soundSource', [['original', '元サイトの音源（ピアノ）'], ['fc', 'ファミコン風'], ['msx', 'MSX風'], ['gb', 'ゲームボーイ風'], ['midi', 'MIDIデバイス']]),
        'カタログ曲と読み込んだMIDIに適用。「自分で弾く」は元音源のままです。') +
      '<label class="of-field"><span>MIDI出力デバイス</span><select id="offline-midi-device"></select>' +
      '<button type="button" id="offline-midi-refresh">デバイスを再取得</button><small id="offline-midi-status"></small></label>' +
      field('ノーマライズ', check('normalize'), '曲全体を解析して自動ゲイン＋リミッターで音割れを防ぎます。') +
      '<div class="of-readout" id="offline-analysis"></div>' +
      field('マスター音量', range('masterVolume', 0, 1.2, 0.01)) +
      field('ループ再生', check('loop')) +
      '<button type="button" id="offline-sample">サンプルMIDIを演奏</button>' +
      '<h3>描画</h3>' +
      field('描画モード', select('renderMode', [['auto', '自動'], ['low', '低'], ['mid', '中'], ['high', '高']]),
        '低: DPR1.0・影/発光なし / 中: DPR1.5・軽い発光 / 高: DPR2.0・全部入り。自動はFPSで段階切替。') +
      field('FPSデバッグ表示', check('fpsDebug')) +
      '<h3>UI自動非表示</h3>' +
      field('自動非表示', check('idleHide')) +
      field('非表示までの秒数', range('idleSeconds', 2, 30, 1)) +
      field('設定ボタンを隠す', check('idleTargets.settings')) +
      field('再生コントロールを隠す', check('idleTargets.controls')) +
      field('曲名を隠す', check('idleTargets.title')) +
      field('左下テキストを隠す', check('idleTargets.leftText')) +
      field('FPS表示を隠す', check('idleTargets.fps')) +
      field('マウスカーソルを隠す', check('idleTargets.cursor')) +
      '<h3>自動カメラ</h3>' +
      field('自動カメラ', check('autoCamera'), '元サイトのカメラプリセット（真上/近接/演奏者/横/鍵盤寄り）を使います。') +
      field('視点変更の方式', select('camMode', [['sequential', '順番（フレーズの切れ目）'], ['random', 'ランダム'], ['excite', '曲の盛り上がり連動'], ['bar', '小節ごと'], ['timed', '一定時間ごと']])) +
      field('視点変更の間隔（秒）', range('camIntervalSec', 4, 120, 1)) +
      field('小節ごとの小節数', range('camBarCount', 1, 32, 1)) +
      field('遷移にかける秒数', range('camTransitionSec', 0.2, 10, 0.1)) +
      field('イージング', select('camEasing', [['linear', 'linear'], ['easeInOut', 'easeInOut'], ['smoothstep', 'smoothstep']])) +
      field('プリセット: 真上 (Overhead)', check('camPresets.overhead')) +
      field('プリセット: 近接 (Close)', check('camPresets.close')) +
      field('プリセット: 演奏者 (Pianist)', check('camPresets.pianist')) +
      field('プリセット: 横 (Side)', check('camPresets.side')) +
      field('プリセット: 鍵盤寄り (Keyside)', check('camPresets.low')) +
      field('カメラ距離の最小（倍率）', range('camDistMin', 0.3, 2.5, 0.05)) +
      field('カメラ距離の最大（倍率）', range('camDistMax', 0.3, 2.5, 0.05)) +
      field('カメラ高さの最小（オフセット）', range('camHeightMin', -400, 800, 10)) +
      field('カメラ高さの最大（オフセット）', range('camHeightMax', -400, 800, 10)) +
      field('左右角度の最小（度）', range('camAngleMin', -90, 90, 1)) +
      field('左右角度の最大（度）', range('camAngleMax', -90, 90, 1)) +
      field('視野角FOV（0=プリセット通り）', range('camFov', 0, 60, 1)) +
      field('曲開始時に初期視点へ戻す', check('camResetOnStart')) +
      field('手動操作後の一時停止（秒）', range('camManualPauseSec', 0, 120, 1)) +
      '<h3>その他</h3>' +
      '<button type="button" id="offline-reset">設定を初期値に戻す</button>' +
      '<p class="of-note">設定は自動保存され、次回起動時に読み込まれます（localStorage: ' + Settings.KEY + '）。' +
      'MIDIファイルは画面へドラッグ＆ドロップでも読み込めます（複数ファイルは先頭のみ）。</p>' +
      '</div></section>');
    document.body.appendChild(panel);
    analysisEl = panel.querySelector('#offline-analysis');
    midiStatusEl = panel.querySelector('#offline-midi-status');
    midiSelectEl = panel.querySelector('#offline-midi-device');

    function togglePanel(force) {
      state.settingsOpen = typeof force === 'boolean' ? force : !state.settingsOpen;
      panel.hidden = !state.settingsOpen;
      document.body.classList.toggle('offline-settings-open', state.settingsOpen);
      if (state.settingsOpen) { setIdleHidden(false); clearTimeout(state.idleTimer); }
      else resetIdle();
    }
    button.addEventListener('click', function () { togglePanel(); });
    panel.querySelector('#offline-settings-close').addEventListener('click', function () { togglePanel(false); });
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state.settingsOpen) {
        e.preventDefault(); e.stopPropagation(); togglePanel(false);
      }
    }, true);
    panel.addEventListener('keydown', function (e) { e.stopPropagation(); });
    panel.addEventListener('pointerdown', function (e) { e.stopPropagation(); });

    panel.querySelectorAll('[data-key]').forEach(function (input) {
      input.addEventListener('input', function () { onSettingInput(input); });
      input.addEventListener('change', function () { onSettingInput(input); });
    });
    panel.querySelector('#offline-reset').addEventListener('click', function () {
      settings = Settings.clone(Settings.DEFAULTS);
      save(); syncPanel(); applyAll();
      toast('設定を初期値に戻しました。');
    });
    panel.querySelector('#offline-sample').addEventListener('click', function () {
      loadEmbedded('assets/sample.mid').then(function (bytes) {
        pickFile('sample.mid', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      }).catch(function () { toast('サンプルMIDIを読み込めませんでした。'); });
    });
    panel.querySelector('#offline-midi-refresh').addEventListener('click', function () {
      midiDevice.connect(settings.midiDeviceId).then(syncMidiUI);
    });
    midiSelectEl.addEventListener('change', function () {
      settings.midiDeviceId = midiSelectEl.value;
      save();
      midiDevice.select(settings.midiDeviceId);
      stopAlternate();
      syncMidiUI();
    });
    midiDevice.onChange = syncMidiUI;
    syncPanel();
    updateAnalysisReadout();
    syncMidiUI();
    applyAll();
    resetIdle();
  }
  function getByPath(obj, path) {
    return path.split('.').reduce(function (o, k) { return o ? o[k] : undefined; }, obj);
  }
  function setByPath(obj, path, value) {
    var keys = path.split('.'), target = obj;
    for (var i = 0; i < keys.length - 1; i++) target = target[keys[i]];
    target[keys[keys.length - 1]] = value;
  }
  function formatValue(key, value) {
    if (key === 'masterVolume') return Math.round(value * 100) + '%';
    if (typeof value === 'number') return String(Math.round(value * 100) / 100);
    return String(value);
  }
  function syncPanel() {
    if (!panel) return;
    panel.querySelectorAll('[data-key]').forEach(function (input) {
      var value = getByPath(settings, input.dataset.key);
      if (input.type === 'checkbox') input.checked = !!value;
      else input.value = value;
      var out = panel.querySelector('[data-out="' + input.dataset.key + '"]');
      if (out) out.textContent = formatValue(input.dataset.key, value);
    });
  }
  function onSettingInput(input) {
    var key = input.dataset.key;
    var value = input.type === 'checkbox' ? input.checked
      : input.type === 'range' ? Number(input.value) : input.value;
    setByPath(settings, key, value);
    settings = Settings.sanitize(settings);
    save();
    var out = panel.querySelector('[data-out="' + key + '"]');
    if (out) out.textContent = formatValue(key, getByPath(settings, key));
    applySetting(key);
  }
  function updateAnalysisReadout() {
    if (!analysisEl) return;
    if (!state.analysis) { analysisEl.textContent = '曲を選ぶと解析結果（推定ピーク/自動ゲイン）を表示します。'; return; }
    var a = state.analysis;
    analysisEl.textContent = '解析: ノート' + a.noteCount + '件 / 最大同時発音 約' + a.maxPoly +
      ' / 推定ピーク ' + a.peak.toFixed(2) + ' / 自動ゲイン ×' + a.gain.toFixed(2) +
      (settings.normalize ? '（適用中）' : '（ノーマライズOFF）');
  }
  function syncMidiUI() {
    if (!midiSelectEl) return;
    var current = settings.midiDeviceId;
    midiSelectEl.innerHTML = midiDevice.outputs.length
      ? midiDevice.outputs.map(function (o) {
          return '<option value="' + o.id.replace(/"/g, '') + '">' +
            String(o.name || o.id).replace(/</g, '&lt;') + '</option>';
        }).join('')
      : '<option value="">（デバイスなし）</option>';
    if (midiDevice.output) midiSelectEl.value = midiDevice.output.id;
    else if (current) midiSelectEl.value = current;
    if (midiStatusEl) midiStatusEl.textContent = midiDevice.status;
  }
  function applySetting(key) {
    if (key === 'soundSource') {
      stopAlternate();
      window.OfflineOriginal.setSource(settings.soundSource);
      bus.setOriginalMuted(!window.OfflineOriginal.originalAudible());
      var h = hooks();
      if (settings.soundSource === 'original' && h) window.OfflineOriginal.activate(h.player);
      if (settings.soundSource === 'midi') midiDevice.connect(settings.midiDeviceId).then(syncMidiUI);
    } else if (key === 'normalize') {
      bus.setNormalize(settings.normalize, state.analysis ? state.analysis.gain : 1);
      updateAnalysisReadout();
    } else if (key === 'masterVolume') {
      bus.setMasterVolume(settings.masterVolume);
    } else if (key === 'renderMode') {
      applyRenderMode();
    } else if (key === 'fpsDebug') {
      if (fpsEl) fpsEl.hidden = !settings.fpsDebug;
    } else if (key.indexOf('idle') === 0) {
      resetIdle();
    } else if (key === 'autoCamera' || key.indexOf('cam') === 0) {
      state.camNextAt = performance.now() + settings.camIntervalSec * 1000;
      var hh = hooks();
      if (settings.autoCamera && hh && hh.view === 'drift') hh.setView(hh.shotName);
      if (hh && settings.camPresets[hh.shotName] === false) {
        beginCameraTransition(settings.camTransitionSec);
        hh.setShot(CameraLib.enabledPresets(settings)[0]);
      }
    }
  }
  function applyAll() {
    ['soundSource', 'normalize', 'masterVolume', 'renderMode', 'fpsDebug', 'idleHide', 'autoCamera']
      .forEach(applySetting);
    if (fpsEl) fpsEl.hidden = !settings.fpsDebug;
  }

  /* ---------- MIDI file intake (validation keeps current playback intact) ---------- */
  function pickFile(name, buffer) {
    var h = hooks();
    if (!h) return;
    var title = name.replace(/\.(midi?|kar)$/i, '').replace(/_+/g, ' ');
    h.pick({ id: 'file:' + name, title: title, composer: '', seconds: 0, data: buffer });
  }
  function intakeFile(file, extraCount) {
    if (!file) return;
    if (!/\.(mid|midi)$/i.test(file.name)) {
      toast('対応していないファイルです。.mid / .midi ファイルをドロップしてください。現在の演奏はそのままです。');
      return;
    }
    file.arrayBuffer().then(function (buffer) {
      var meta;
      try {
        meta = Midi.parseSMF(buffer);
      } catch (err) {
        toast('MIDIファイルを読み込めませんでした: ' + err.message + ' 現在の演奏はそのままです。');
        return;
      }
      state.pendingMeta = meta;
      if (extraCount > 0) toast('複数ファイルがドロップされたため、先頭のファイルだけを読み込みます。');
      pickFile(file.name, buffer);
    }).catch(function () {
      toast('ファイルを読み込めませんでした。現在の演奏はそのままです。');
    });
  }
  window.addEventListener('drop', function (e) {
    if (document.querySelector('dialog[open]')) return;
    var files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    e.preventDefault(); e.stopPropagation();
    /* Reset the original drag counter so its overlay does not stick. */
    for (var i = 0; i < 12; i++) window.dispatchEvent(new Event('dragleave'));
    document.body.classList.remove('dragging');
    intakeFile(files[0], files.length - 1);
  }, true);
  document.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'file' && e.target.files && e.target.files[0]) {
      e.stopPropagation();
      var file = e.target.files[0];
      e.target.value = '';
      intakeFile(file, 0);
    }
  }, true);

  /* ---------- FPS readout ---------- */
  var fpsUpdatedAt = 0;
  function updateFpsReadout() {
    if (!fpsEl || !settings.fpsDebug) return;
    var h = hooks();
    var tier = h && h.scaler ? h.scaler.tier : '-';
    fpsEl.textContent = state.fpsEma.toFixed(0) + ' fps / ' + state.frameMsEma.toFixed(1) + ' ms' +
      ' / 描画:' + (settings.renderMode === 'auto' ? '自動(' + LEVEL_NAMES[state.renderLevel] + ')' : settings.renderMode) +
      ' tier:' + tier + ' DPR上限:' + DPR_CAPS[state.renderLevel].toFixed(1) +
      ' / 音源:' + settings.soundSource + ' voices:' + synth.activeCount();
  }

  /* ---------- main poll loop ---------- */
  function frame(now) {
    requestAnimationFrame(frame);
    if (state.lastFrameAt) {
      var dt = now - state.lastFrameAt;
      if (dt > 0 && dt < 250) {
        state.frameMsEma = state.frameMsEma * 0.92 + dt * 0.08;
        state.fpsEma = 1000 / Math.max(1, state.frameMsEma);
      }
    }
    state.lastFrameAt = now;
    buildUI();
    var h = hooks();
    if (!h) return;

    /* live mode transitions */
    var live = !!h.live;
    if (live !== state.liveMode) {
      state.liveMode = live;
      window.OfflineOriginal.setLiveMode(live);
      bus.setOriginalMuted(!window.OfflineOriginal.originalAudible());
      stopAlternate();
    }

    /* piece change */
    if (h.piece && h.piece !== state.lastPiece) {
      state.lastPiece = h.piece;
      onPieceChange(h.piece, h.meta);
    }

    /* playing state: left-bottom text + scheduler reset + loop */
    var playing = !!h.playing && !!h.piece;
    document.body.classList.toggle('offline-playing', playing);
    if (playing !== state.wasPlaying) {
      if (!playing) {
        stopAlternate();
        var nearEnd = h.piece && h.time >= h.piece.duration - 0.35 &&
          document.body.classList.contains('browsing');
        if (nearEnd && settings.loop && !live) {
          h.restart();
          state.wasPlaying = true;
          return;
        }
      } else {
        state.schedReset = true;
      }
      state.wasPlaying = playing;
    }

    /* manual camera change detection */
    if (h.view !== state.camLastView) {
      if (state.camLastView !== null && settings.autoCamera) {
        state.camManualPauseUntil = now + settings.camManualPauseSec * 1000;
        state.camNextAt = Math.max(state.camNextAt, state.camManualPauseUntil);
      }
      state.camLastView = h.view;
    }
    if (h.shotName !== state.camLastShotName) {
      if (state.camLastShotName !== null && !state.camFromShot) {
        beginCameraTransition(settings.camTransitionSec);
      }
      state.camLastShotName = h.shotName;
    }
    autoCameraStep(now);

    /* render auto level */
    if (settings.renderMode === 'auto') {
      var secondsAtLevel = (now - state.levelSince) / 1000;
      var nextLevel = CameraLib.autoRenderStep(state.renderLevel, state.fpsEma, secondsAtLevel);
      if (nextLevel !== state.renderLevel) applyRenderLevel(nextLevel);
    }
    if (now - fpsUpdatedAt > 500) {
      fpsUpdatedAt = now; updateFpsReadout();
      /* Hand shadow casters appear after loadHands; keep them in sync. */
      if (h.renderer && h.renderer.casters) {
        h.renderer.casters.forEach(function (c) { c.copy.visible = state.renderLevel > 0; });
      }
    }
  }
  requestAnimationFrame(frame);
  if (settings.soundSource === 'midi') {
    /* Connect lazily on first user gesture to satisfy browser permission UX. */
    window.addEventListener('pointerdown', function once() {
      window.removeEventListener('pointerdown', once);
      midiDevice.connect(settings.midiDeviceId).then(syncMidiUI);
    });
  }
})();
