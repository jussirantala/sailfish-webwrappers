// Polyfills for features missing from Gecko 115 (Sailfish WebView). Runs in a sandbox whose
// prototype is the page window, before page scripts. Only defines what is missing.
(function (window) {
    var Intl = window.Intl;
    if (Intl && typeof Intl.Segmenter !== "function") {
        var GRAPHEME = /\P{M}\p{M}*(?:‍\P{M}\p{M}*)*|\p{M}+/gu;
        var WORD = /[\p{L}\p{N}\p{M}_'’]+|\s+|[^\p{L}\p{N}\p{M}_'’\s]/gu;
        var SENTENCE = /[^.!?。]+(?:[.!?。]+|$)\s*|[.!?。]+\s*/g;
        var WORDLIKE = /[\p{L}\p{N}]/u;

        var Segmenter = function Segmenter(locales, options) {
            if (!(this instanceof Segmenter)) throw new TypeError("Constructor Intl.Segmenter requires 'new'");
            var g = (options && options.granularity) || "grapheme";
            if (g !== "grapheme" && g !== "word" && g !== "sentence") throw new RangeError("Invalid granularity: " + g);
            this._g = g;
            var loc = Array.isArray(locales) ? locales[0] : locales;
            this._locale = loc || (window.navigator && window.navigator.language) || "en";
        };
        var segmentAll = function (g, input) {
            var re = g === "word" ? WORD : g === "sentence" ? SENTENCE : GRAPHEME;
            var out = [], m;
            re.lastIndex = 0;
            while ((m = re.exec(input)) !== null) {
                if (m[0] === "") { re.lastIndex++; continue; }
                var s = { segment: m[0], index: m.index, input: input };
                if (g === "word") s.isWordLike = WORDLIKE.test(m[0]);
                out.push(s);
            }
            return out;
        };
        var Segments = function (g, input) { this._g = g; this._input = input; };
        Segments.prototype[Symbol.iterator] = function () {
            var list = segmentAll(this._g, this._input), i = 0;
            return { next: function () { return i < list.length ? { value: list[i++], done: false } : { value: undefined, done: true }; },
                     [Symbol.iterator]: function () { return this; } };
        };
        Segments.prototype.containing = function (index) {
            index = index === undefined ? 0 : Number(index);
            var list = segmentAll(this._g, this._input);
            for (var i = 0; i < list.length; i++)
                if (index >= list[i].index && index < list[i].index + list[i].segment.length) return list[i];
            return undefined;
        };
        Segmenter.prototype.segment = function (input) { return new Segments(this._g, String(input)); };
        Segmenter.prototype.resolvedOptions = function () { return { locale: this._locale, granularity: this._g }; };
        Segmenter.supportedLocalesOf = function (l) { return Array.isArray(l) ? l.slice() : (l ? [l] : []); };
        Object.defineProperty(Segmenter.prototype, Symbol.toStringTag, { value: "Intl.Segmenter" });
        Object.defineProperty(Intl, "Segmenter", { value: Segmenter, writable: true, configurable: true });
    }
})(window);
