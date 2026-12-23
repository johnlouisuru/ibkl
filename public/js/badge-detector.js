// Badge detector tuned for long range. Classic script (not a module) so it
// can be loaded by the Web Worker via importScripts and by Node tests.
//
// The stock js-aruco2 detector drops candidates whose corners are within
// 10 px of another candidate. For a far-away badge the black border's inner
// and outer outlines are closer than that, so the badge was discarded and
// nothing under ~64 px wide was ever found. With 3 px it reads badges down
// to ~16–24 px wide, which is roughly 2.5× the shooting range.
(function (root) {
  function createBadgeDetector(AR, CV, opts) {
    var d = new AR.Detector({ dictionaryName: opts.dictionary, maxHammingDistance: opts.maxHamming });
    d.detect = function (image) {
      CV.grayscale(image, this.grey);
      CV.adaptiveThreshold(this.grey, this.thres, 2, 7);
      this.contours = CV.findContours(this.thres, this.binary);
      this.candidates = this.findCandidates(this.contours, image.width * 0.01, 0.05, 4);
      this.candidates = this.clockwiseCorners(this.candidates);
      this.candidates = this.notTooNear(this.candidates, 3);
      var found = this.findMarkers(this.grey, this.candidates, 49);
      // Keep the biggest outline per id (guards against doubled outlines).
      var best = {};
      for (var i = 0; i < found.length; i++) {
        var m = found[i];
        if (!best[m.id] || CV.perimeter(m.corners) > CV.perimeter(best[m.id].corners)) best[m.id] = m;
      }
      return Object.keys(best).map(function (k) { return best[k]; });
    };
    return d;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { createBadgeDetector: createBadgeDetector };
  else root.createBadgeDetector = createBadgeDetector;
})(this);
