/* Web MIDI output device handling. */
(function (root) {
  'use strict';
  function noteOnBytes(channel, pitch, velocity127) {
    return [0x90 | (channel & 15), pitch & 127, Math.max(1, Math.min(127, Math.round(velocity127)))];
  }
  function noteOffBytes(channel, pitch) { return [0x80 | (channel & 15), pitch & 127, 0]; }
  function pedalBytes(channel, down) { return [0xb0 | (channel & 15), 64, down ? 127 : 0]; }
  function allNotesOffBytes(channel) { return [0xb0 | (channel & 15), 123, 0]; }

  function MidiDevice() {
    this.access = null; this.output = null; this.outputs = [];
    this.status = '未接続（音源で「MIDIデバイス」を選ぶと接続します）';
    this.onChange = null;
  }
  MidiDevice.prototype.supported = function () {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  };
  MidiDevice.prototype.refresh = function (preferredId) {
    var self = this;
    this.outputs = this.access ? Array.from(this.access.outputs.values()) : [];
    var chosen = null;
    if (preferredId) chosen = this.outputs.find(function (o) { return o.id === preferredId; }) || null;
    if (!chosen && this.output && this.outputs.indexOf(this.output) >= 0) chosen = this.output;
    if (!chosen) chosen = this.outputs[0] || null;
    if (chosen !== this.output) this.allNotesOff();
    this.output = chosen;
    this.status = !this.supported()
      ? 'このブラウザは Web MIDI API に対応していません（Chrome / Edge 推奨）。他の音源へ切り替えてください。'
      : this.outputs.length
        ? '接続中: ' + (this.output ? (this.output.name || this.output.id) : 'なし')
        : 'MIDI出力デバイスが見つかりません。デバイスを接続してから再取得してください。file:// では権限が下りない場合があります。その場合は他の音源を使ってください。';
    if (this.onChange) this.onChange(this);
    return this.outputs;
  };
  MidiDevice.prototype.connect = function (preferredId) {
    var self = this;
    if (!this.supported()) { this.refresh(preferredId); return Promise.resolve(false); }
    if (this.access) { this.refresh(preferredId); return Promise.resolve(!!this.output); }
    return navigator.requestMIDIAccess({ sysex: false }).then(function (access) {
      self.access = access;
      access.onstatechange = function () { self.refresh(preferredId); };
      self.refresh(preferredId);
      return !!self.output;
    }).catch(function (err) {
      self.status = 'MIDIデバイスへのアクセスが許可されませんでした（' + (err && err.name ? err.name : 'error') +
        '）。file:// では制限される場合があります。他の音源へ切り替えてください。';
      if (self.onChange) self.onChange(self);
      return false;
    });
  };
  MidiDevice.prototype.select = function (id) {
    this.allNotesOff();
    var found = this.outputs.find(function (o) { return o.id === id; });
    if (found) this.output = found;
    this.refresh(id);
  };
  MidiDevice.prototype.send = function (bytes, timestamp) {
    if (!this.output) return false;
    try { this.output.send(bytes, timestamp); return true; } catch (e) { return false; }
  };
  MidiDevice.prototype.noteOn = function (channel, pitch, velocity, timestamp) {
    return this.send(noteOnBytes(channel, pitch, velocity * 127), timestamp);
  };
  MidiDevice.prototype.noteOff = function (channel, pitch, timestamp) {
    return this.send(noteOffBytes(channel, pitch), timestamp);
  };
  MidiDevice.prototype.pedal = function (channel, down, timestamp) {
    return this.send(pedalBytes(channel, down), timestamp);
  };
  MidiDevice.prototype.allNotesOff = function () {
    if (!this.output) return;
    for (var ch = 0; ch < 16; ch++) {
      this.send(pedalBytes(ch, false));
      this.send(allNotesOffBytes(ch));
    }
  };
  var api = {
    noteOnBytes: noteOnBytes, noteOffBytes: noteOffBytes,
    pedalBytes: pedalBytes, allNotesOffBytes: allNotesOffBytes, MidiDevice: MidiDevice
  };
  root.OfflineMidiDevice = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
