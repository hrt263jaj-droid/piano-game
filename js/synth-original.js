/* Original site sound source control. The sample engine itself stays in app.js;
   this module only decides muting and whether samples need loading at all. */
(function (root) {
  'use strict';
  var state = { source: 'original', liveMode: false };
  var api = {
    setSource: function (source) { state.source = source; },
    setLiveMode: function (live) { state.liveMode = !!live; },
    /* Play-it-yourself mode always uses the original samples. */
    originalAudible: function () { return state.liveMode || state.source === 'original'; },
    skipSamples: function () { return !api.originalAudible(); },
    activate: function (player) {
      /* Switching back to the original source: make sure samples stream in. */
      try {
        var bank = player && player.performance && player.performance.bank;
        if (bank && bank.stream) bank.stream().catch(function () {});
      } catch (e) { /* bank not ready yet; normal prepare path will load */ }
    }
  };
  root.OfflineOriginal = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
