/* ============================================================
   clock.js — the time the launcher shows, right even when the TV
   gives its web apps a wrong one.

   Some Samsung TVs give their apps another time zone than their own
   clock (an hour off, the minutes right; Plex and APL TV were wrong on
   them too, Reddit, December 2026). The Home Screen clock, Control
   Center, the screensaver and the day and night looks were an hour off.
   Here the TV's own clock (tizen.time) is compared with the web
   engine's, and its time is used only when that is sure. A time chosen
   by hand (Settings > General & Privacy > Clock) wins on every screen.

   Loaded first, before anything reads the time. Nothing is touched on
   a TV whose time is right. ES5 only.
   ============================================================ */
(function (global) {
    "use strict";

    var APL = global.APL = global.APL || {};
    var D0 = global.Date, P = D0.prototype, own = {}, S = 0, on = false, how = "", zone = "", seen = "";
    ["getTimezoneOffset", "getTime", "setTime"].forEach(function (k) { own[k] = P[k]; });

    // minutes east of UTC, as the web engine writes the time now
    function engineOff(t) { return -own.getTimezoneOffset.call(new D0(t)); }
    // the same for a zone by its name ("America/New_York"), from the engine's own table; null when it doesn't know it
    function zoneOff(z, t) {
        try {
            var m = new global.Intl.DateTimeFormat("en-US", { timeZone: z, hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
                .format(new D0(t)).match(/\d+/g).map(Number);
            return Math.round((D0.UTC(m[2], m[0] - 1, m[1], m[3] % 24, m[4], m[5]) - t) / 900000) * 15;
        } catch (e) { return null; }
    }
    /* Samsung: the TV's own clock next to the engine's. Its time is used only when it holds together: a real zone
       ("Region/City", never UTC, which is what a TV answers when it doesn't know), and either the engine agrees on that
       zone's time (it was simply using another zone), or both name the same zone and differ by an hour or two (summer time). */
    function fromTv(t) {
        var tz = global.tizen && global.tizen.time, d, z, off, js = engineOff(t), mine = "";
        if (!tz || !tz.getCurrentDateTime || !tz.getLocalTimezone) return null;
        try {
            d = tz.getCurrentDateTime(); z = String(tz.getLocalTimezone() || "");
            off = Math.round((D0.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) - t) / 900000) * 15;
        } catch (e) { return null; }
        if (isNaN(off) || Math.abs(off) > 14 * 60) return null;
        try { mine = global.Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) {}
        var real = /^[A-Za-z_]+\/[A-Za-z_\/+-]+$/.test(z) && !/^Etc\//.test(z), same = z === mine;
        var sure = off !== js && real && (same ? Math.abs(off - js) <= 120 : zoneOff(z, t) === off);
        seen = "engine UTC" + sign(js) + ", TV UTC" + sign(off) + " (" + (z || "?") + (same ? ", same zone" : ", another zone") + ")" +
               (off === js ? "" : sure ? ": the TV's time is used" : ": not sure, the engine's is kept");
        return sure ? { shift: off - js, zone: z } : { shift: 0, zone: "" };
    }
    function sign(m) { var a = Math.abs(m); return (m < 0 ? "-" : "+") + Math.floor(a / 60) + (a % 60 ? ":" + (a % 60) : ""); }
    // chosen by hand, in minutes: this screen's, read before js/system.js is there
    function byHand() {
        try {
            var p = JSON.parse(global.localStorage.getItem("apl.prefs") || "{}") || {};
            return typeof p.clockShift === "number" && Math.abs(p.clockShift) <= 14 * 60 ? p.clockShift : null;
        } catch (e) { return null; }
    }
    function work() {
        var h = byHand(), a = fromTv(D0.now());
        zone = h === null && a ? a.zone : "";
        how = h !== null ? "hand" : a && a.shift ? "tv" : "";
        S = h !== null ? h : a ? a.shift : 0;
        if (S && !on) install();
    }

    /* The page's Date, moved by S minutes: every file keeps writing the time as before */
    function moved(d) { return new D0(own.getTime.call(d) + S * 60000); }
    // a date written without its zone is a local one; "2026-12-21" alone is UTC, as the engines read it
    function isLocal(s) { return !/^\s*[+-]?\d{4,6}(-\d\d){0,2}\s*$/.test(s) && !/(Z|GMT|UTC|[+-]\d\d:?\d\d)\s*(\([^)]*\))?\s*$/i.test(s); }
    function read(s) { return D0.parse(s) - (isLocal(String(s)) ? S * 60000 : 0); }
    function install() {
        on = true;
        ["getFullYear", "getYear", "getMonth", "getDate", "getDay", "getHours", "getMinutes", "toString", "toDateString", "toTimeString"].forEach(function (k) {
            var f = P[k]; if (f) P[k] = function () { return f.call(moved(this)); };
        });
        ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"].forEach(function (k) {
            var f = P[k]; P[k] = function (l, o) { return f.call(o && o.timeZone ? this : moved(this), l, o); };
        });
        ["setFullYear", "setYear", "setMonth", "setDate", "setHours", "setMinutes"].forEach(function (k) {
            var f = P[k]; if (f) P[k] = function () { var m = moved(this); f.apply(m, arguments); return own.setTime.call(this, own.getTime.call(m) - S * 60000); };
        });
        P.getTimezoneOffset = function () { return own.getTimezoneOffset.call(moved(this)) - S; };
        function Local(y, mo, d, h, mi, s, ms) {
            var n = arguments.length;
            if (!(this instanceof Local)) return new Local().toString();
            if (!n) return new D0();
            if (n === 1) return new D0(typeof y === "string" ? read(y) : y);
            return new D0(new D0(y, mo, d === undefined ? 1 : d, h || 0, mi || 0, s || 0, ms || 0).getTime() - S * 60000);
        }
        Local.prototype = P;
        Local.now = function () { return D0.now(); };
        Local.UTC = D0.UTC;
        Local.parse = read;
        P.constructor = Local;
        global.Date = Local;
    }

    try { work(); } catch (e) { S = 0; }
    // what was seen, in the screen's log (never checked on a real TV yet)
    if (seen || how === "hand") try { global.console.log("clock: " + (how === "hand" ? "by hand " + sign(S) + (seen ? " (" + seen.replace(/: .*$/, "") + ")" : "") : seen)); } catch (e) {}
    // summer time, or a TV awake again days later: looked at again when the launcher comes back (its answer costs nothing;
    // every reading of the time uses the shift of the moment)
    if (global.document && global.document.addEventListener) global.document.addEventListener("visibilitychange", function () {
        if (!global.document.hidden) try { work(); } catch (e) {}
    });

    APL.clock = {
        shift: function () { return S; },
        how: function () { return how; },              // "": as the engine says, "tv": the TV's own clock, "hand": chosen in Settings
        zone: function () { return zone; },            // the TV's zone when it is not the engine's
        said: function () { return seen; },
        // the time it would be with that shift ("auto": the automatic one), for Settings
        at: function (min) {
            var m = min === "auto" || typeof min !== "number" ? (function () { var a = fromTv(D0.now()); return a ? a.shift : 0; })() : min;
            return new global.Date(D0.now() + (m - S) * 60000);
        }
    };
})(window);
