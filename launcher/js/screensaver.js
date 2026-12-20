/* ============================================================
   screensaver.js — Apple TV–style screen saver.

   "aerial" type (the default): Apple's real Aerial videos
   (js/aerials.js), streamed live, with a crossfade between two
   videos and the place name at the bottom left — just like on Apple TV.
   By day, daytime videos are preferred; at night, night ones.
   If the videos don't start (no network…), it falls back to the "art"
   type: the apps' artwork slowly scrolling by, and it tries again the
   next time.
   "dark" type: a clock on a black background.
   On request, the clock moves from corner to corner (OLED screens).
   Any key exits the screen saver without triggering an action.
   ============================================================ */
(function (global) {
    "use strict";

    var APL = global.APL, sys = APL.sys;
    var root, layers, vids, labelEl, timeEl;
    /* Idle time on the page's own clock, not the date: the screen starts at 1970 and only gets the
       time once online, and that jump looked like 56 years without a key (the screen saver at boot). */
    function now() { return global.performance && performance.now ? performance.now() : Date.now(); }
    var active = false, lastInput = now(), slideTimer = null, watchdog = null;
    var idx = 0, cur = 0, vcur = 0, tries = 0, history = [];
    var MAX_TRIES = 3;

    function el(tag, cls) { var e = document.createElement(tag); e.className = cls; return e; }

    function buildDom() {
        root = el("div", "saver");
        layers = [el("div", "saver__img"), el("div", "saver__img")];
        layers.forEach(function (l) { root.appendChild(l); });
        vids = [el("video", "saver__video"), el("video", "saver__video")];
        vids.forEach(function (v) {
            v.muted = true; v.setAttribute("muted", ""); v.setAttribute("playsinline", "");
            v.preload = "auto";
            root.appendChild(v);
        });
        root.appendChild(el("div", "saver__shade"));
        timeEl = el("div", "saver__time");
        labelEl = el("div", "saver__label");
        root.appendChild(timeEl); root.appendChild(labelEl);
        document.body.appendChild(root);
    }

    function clock() {
        var d = new Date(), h = d.getHours(), m = ((d.getMinutes()) < 10 ? "0" : "") + d.getMinutes();
        timeEl.textContent = sys.pref("clock24") ? ((h) < 10 ? "0" : "") + h + ":" + m : ((h % 12) || 12) + ":" + m;
    }

    function showLabel(text) {
        labelEl.classList.remove("is-shown");
        labelEl.textContent = text || "";
        if (!text) return;
        setTimeout(function () { labelEl.classList.add("is-shown"); }, 1800);
        setTimeout(function () { labelEl.classList.remove("is-shown"); }, 9000);
    }

    /* ---------- Aerial videos ---------- */
    function pickAerial() {
        var off = sys.pref("aerialHidden");
        var list = (global.APL_AERIALS || []).filter(function (a) { return off.indexOf(a[1]) === -1 && off.indexOf(a[0]) === -1; });
        if (!list.length) return null;
        var h = new Date().getHours(), night = h < 7 || h >= 20;
        var pool = list.filter(function (a) {
            var tod = a[2];
            return (night ? tod === "night" : tod !== "night") && history.indexOf(a[3]) === -1;
        });
        if (!pool.length) { history = []; pool = list; }
        var a = pool[Math.floor(Math.random() * pool.length)];
        history.push(a[3]); if (history.length > 30) history.shift();
        return a;
    }

    /* A video that doesn't come: the next one. After several failures, the artwork. */
    function aerialFailed() {
        clearTimeout(watchdog);
        if (!active) return;
        relayAgain();
        if (++tries < MAX_TRIES) { nextAerial(); return; }
        stopVideos();
        startArt();
    }

    function nextAerial() {
        var a = pickAerial();
        if (!a) { startArt(); return; }
        var next = vids[1 - vcur], prev = vids[vcur];
        clearTimeout(watchdog);
        // No picture after 15 s (slow network, format refused): try another video.
        watchdog = setTimeout(aerialFailed, 15000);
        next.onplaying = function () {
            clearTimeout(watchdog);
            // A picture, not only a clock running: a Fire TV could "play" the 4K HEVC in black (#72). No size or
            // no progress after 4 s: the other source, then another video. Android only: on Samsung this check
            // stopped Aerial videos that were playing fine (#77).
            var at = next.currentTime;
            if (ANDROID) setTimeout(function () {
                if (!active || vids[vcur] !== next || !next.onerror) return;
                if (!next.videoWidth || next.currentTime <= at) next.onerror();
            }, 4000);
            tries = 0;
            next.classList.add("is-on");
            prev.classList.remove("is-on");
            setTimeout(function () { try { prev.pause(); prev.removeAttribute("src"); prev.load(); } catch (e) {} }, 2600);
            vcur = 1 - vcur;
            showLabel(APL.t(a[0]));
        };
        next.onended = function () { if (active) nextAerial(); };
        // The 4K in HEVC, otherwise the same video in 1080p. The screen decodes only one 4K at a time: during
        // the crossfade, the old one stops on its last frame while the new one plays. On Android the 1080p
        // H.264 first: a Fire TV played the 4K HEVC in black, place name and all (#72), and every Android
        // box decodes H.264.
        var android = !!(APL.platform && APL.platform.name === "android");
        var sources = (android ? [a[4], a[3]] : [a[3], a[4]]).filter(Boolean);
        next.onerror = function () {
            sources.shift();
            if (!sources.length || !active) { aerialFailed(); return; }
            next.src = http(sources[0]);
            try { var again = next.play(); if (again && again.catch) again.catch(function () {}); } catch (e) {}
        };
        withRelay(function () {
            if (!active || next.onerror === null) return;
            next.src = http(sources[0]);
            try { var p = next.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
        });
    }

    /* Where a video is read from. Apple's server is https only since December 2026 (its http address redirects
       there), with a certificate the screens don't know: the launcher's service on the screen relays it
       (sys.aerialBase, asked once and again after a failure), and on Android the app does (1.3.16, #87). The PC
       preview: straight from Apple. */
    var relay = { base: null, known: false, asking: null };
    function withRelay(fn) {
        if (relay.known) { fn(); return; }
        if (!relay.asking) {
            relay.asking = (sys.aerialBase ? sys.aerialBase() : Promise.resolve(null)).then(function (b) {
                relay.base = b || null; relay.known = true; relay.asking = null;
            }, function () { relay.base = null; relay.known = true; relay.asking = null; });
        }
        relay.asking.then(fn);
    }
    function relayAgain() { relay.known = false; if (sys.aerialAgain) sys.aerialAgain(); }
    function http(url) {
        var u = String(url).replace(/^http:/, "https:");
        return relay.base ? relay.base + u.replace(/^https:\/\/sylvan\.apple\.com\//, "") : u;
    }
    var ANDROID = !!(APL.platform && APL.platform.name === "android");

    function stopVideos() {
        clearTimeout(watchdog);
        (vids || []).forEach(function (v) {
            v.onplaying = v.onended = v.onerror = null;
            v.classList.remove("is-on");
            try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) {}
        });
    }

    /* ---------- app artwork ---------- */
    function slides() {
        var list = ((APL.allApps && APL.allApps()) || []).filter(function (a) { return a.bg; });
        return list.length ? list : [{ name: "APL Launcher", bg: null }];
    }

    function nextArt() {
        clock();
        var list = slides(), s = list[idx % list.length]; idx++;
        var nextLayer = layers[1 - cur];
        nextLayer.style.backgroundImage = s.bg ? "url('" + s.bg + "')" : "none";
        nextLayer.classList.remove("is-on", "is-pan-a", "is-pan-b");
        void nextLayer.offsetWidth;
        nextLayer.classList.add("is-on", idx % 2 ? "is-pan-a" : "is-pan-b");
        layers[cur].classList.remove("is-on");
        cur = 1 - cur;
        showLabel(s.name);
    }

    function startArt() {
        clearInterval(slideTimer);
        root.classList.remove("is-video");
        nextArt();
        slideTimer = setInterval(nextArt, 14000);
    }

    /* ---------- moving clock ----------
       Settings › Screen Saver › Move the Clock, for OLED screens: every 1 to 5 minutes the clock goes to
       the next corner, clockwise, a few pixels off each time, so it never lands twice on the same spot.
       Each corner is measured from its own two edges, so a wider time (9:59, then 10:00) grows inward. */
    var moveTimer = null, corner = 0, EDGE_X = 90, EDGE_Y = 60, JITTER = 28;
    function nudge(edge) { return (edge + Math.floor(Math.random() * (JITTER + 1))) + "px"; }
    function placeClock(c) {
        var s = timeEl.style, right = c === 1 || c === 2, bottom = c >= 2;
        s.top = bottom ? "auto" : nudge(EDGE_Y);
        s.bottom = bottom ? nudge(EDGE_Y) : "auto";
        s.left = right ? "auto" : nudge(EDGE_X);
        s.right = right ? nudge(EDGE_X) : "auto";
        s.width = "auto"; s.transform = "none"; s.textAlign = right ? "right" : "left";
        // The place name of the Aerial videos sits at the bottom left: across the screen while the clock is there
        labelEl.style.left = c === 3 ? "auto" : "";
        labelEl.style.right = c === 3 ? EDGE_X + "px" : "";
    }
    function moveClock() {
        if (!active) return;
        corner = (corner + 1) % 4;                              // 0 top left, 1 top right, 2 bottom right, 3 bottom left
        if (root.classList.contains("no-motion")) { placeClock(corner); return; }
        timeEl.classList.add("is-away");                        // fades out, moves, fades back in
        setTimeout(function () {
            if (!active) return;
            placeClock(corner);
            timeEl.classList.remove("is-away");
        }, 900);
    }
    function startMoving() {
        stopMoving();
        var every = sys.pref("screensaverClockMove");
        if (!every) return;
        root.classList.add("is-moving");
        corner = 1;                                             // top right, where the small clock always was
        placeClock(corner);
        moveTimer = setInterval(moveClock, every * 60000);
    }
    function stopMoving() {
        clearInterval(moveTimer);
        moveTimer = null;
        timeEl.removeAttribute("style");
        labelEl.removeAttribute("style");
        timeEl.classList.remove("is-away");
        root.classList.remove("is-moving");
    }

    /* ---------- start / stop ---------- */
    function start() {
        if (active) return;
        if (!root) buildDom();
        /* The connect form leaves the focus in a text field, and the launcher
           ignores keys while one is focused: the saver could not be closed. */
        var ae = document.activeElement;
        if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && ae.blur) ae.blur();
        active = true;
        root.classList.toggle("no-motion", !!sys.pref("reduceMotion"));
        root.classList.add("is-active");
        clock();
        var style = sys.pref("screensaverStyle");
        root.classList.toggle("is-dark", style === "dark");
        root.classList.toggle("is-clock", style === "clock");
        startMoving();
        if (style === "dark") return;
        if (style === "aerial" && !sys.PREVIEW_NO_VIDEO) {
            root.classList.add("is-video");
            tries = 0;
            nextAerial();
        } else {
            startArt();
        }
    }

    function stop() {
        if (!active) return;
        active = false;
        clearInterval(slideTimer);
        stopMoving();
        stopVideos();
        layers.forEach(function (l) { l.classList.remove("is-on"); });
        root.classList.remove("is-active", "is-video");
        lastInput = now();
    }

    // Any key: resets the idle time; if the screen saver is running, exits it without acting.
    APL.addHotkey(function () {
        lastInput = now();
        if (active) { stop(); return true; }
        return false;
    });

    // The Control Center over the apps (LG, webos.js) is a page of its own: never a screen saver there
    if (!APL.ccOverlay) setInterval(function () {
        var delay = sys.pref("screensaverDelay");
        // Only with the launcher really in front: an app over it can leave the page "visible", and the
        // screen saver would then greet the return to the Home Screen
        var front = document.visibilityState !== "hidden" && (!document.hasFocus || document.hasFocus());
        if (!active && delay && front && now() - lastInput > delay * 60000) start();
        if (active) clock();
    }, 10000);

    // Back from an app, or Home (an app control, not a key): the Home Screen, never the screen saver.
    // The idle time starts again from there, not from the last key pressed in the launcher.
    function back() { if (active) stop(); lastInput = now(); }
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") stop();
        else back();
    });
    global.addEventListener("appcontrol", back);

    /* touch: a screen that draws its own keys (the Home app) consumes them
       before the launcher's hotkey above, so it has to say the viewer is
       there, or the saver comes up over it. */
    APL.screensaver = { start: start, stop: stop, isActive: function () { return active; },
        touch: function () { lastInput = now(); } };

    /* ---------- Aerial behind the Home Screen ----------
       Settings › Appearance › Top Shelf › Wallpaper › Aerial (Video) (30/11: a video behind the Home Screen is
       among the most asked for in every launcher). The Top Shelf layers are see-through then (genart.js gives
       the wallpaper the css "transparent"), and two videos under them follow each other with a crossfade,
       as in the screen saver. They play only with the Home Screen in front: not under an app, the screen
       saver (which plays its own) or a trailer. The 1080p H.264 copy: one 4K HEVC decode the whole time
       left the screen less smooth, and under the glass and the shade the 4K shows no more. */
    var home = { el: null, vids: null, cur: 0, on: false, tries: 0, watchdog: 0, pausedAt: 0, history: [] };
    function homeBuild() {
        home.el = el("div", "homeaerial");
        home.vids = [el("video", "homeaerial__video"), el("video", "homeaerial__video")];
        home.vids.forEach(function (v) {
            v.muted = true; v.setAttribute("muted", ""); v.setAttribute("playsinline", "");
            v.preload = "auto";
            home.el.appendChild(v);
        });
        // Under every Top Shelf layer: they are added before #bgA, so the very start of the page is under them all
        document.body.insertBefore(home.el, document.body.firstChild);
    }
    function homePick() {
        var off = sys.pref("aerialHidden");
        var list = (global.APL_AERIALS || []).filter(function (a) { return off.indexOf(a[1]) === -1 && off.indexOf(a[0]) === -1; });
        if (!list.length) return null;
        var h = new Date().getHours(), night = h < 7 || h >= 20;
        var pool = list.filter(function (a) { return (night ? a[2] === "night" : a[2] !== "night") && home.history.indexOf(a[4]) === -1; });
        if (!pool.length) { home.history = []; pool = list; }
        var a = pool[Math.floor(Math.random() * pool.length)];
        home.history.push(a[4]); if (home.history.length > 30) home.history.shift();
        return a;
    }
    function homeNext() {
        if (!home.on) return;
        var a = homePick();
        if (!a) return;
        var next = home.vids[1 - home.cur], prev = home.vids[home.cur], sources = [a[4], a[3]].filter(Boolean);
        clearTimeout(home.watchdog);
        home.watchdog = setTimeout(homeFailed, 15000);
        next.onplaying = function () {
            clearTimeout(home.watchdog);
            var at = next.currentTime;
            if (ANDROID) setTimeout(function () {
                if (!home.on || home.vids[home.cur] !== next || !next.onerror) return;
                if (!next.videoWidth || next.currentTime <= at) next.onerror();
            }, 4000);
            home.tries = 0;
            next.classList.add("is-on");
            prev.classList.remove("is-on");
            setTimeout(function () { if (home.vids[home.cur] === next) { try { prev.pause(); prev.removeAttribute("src"); prev.load(); } catch (e) {} } }, 2600);
            home.cur = 1 - home.cur;
        };
        next.onended = homeNext;
        next.onerror = function () {
            sources.shift();
            if (!sources.length || !home.on) { homeFailed(); return; }
            next.src = http(sources[0]);
            try { var again = next.play(); if (again && again.catch) again.catch(function () {}); } catch (e) {}
        };
        withRelay(function () {
            if (!home.on || next.onerror === null) return;
            next.src = http(sources[0]);
            try { var p = next.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
        });
    }
    /* Three videos that won't come (no network): the layers stay black, and it tries again in five minutes */
    function homeFailed() {
        clearTimeout(home.watchdog);
        if (!home.on) return;
        relayAgain();
        if (++home.tries < 3) { homeNext(); return; }
        home.tries = 0;
        homeStop();
        home.pausedAt = now() + 5 * 60000;
    }
    function homeStop() {
        if (!home.el) return;
        home.on = false;
        clearTimeout(home.watchdog);
        home.vids.forEach(function (v) {
            v.onplaying = v.onended = v.onerror = null;
            v.classList.remove("is-on");
            try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) {}
        });
        home.el.classList.remove("is-on");
    }
    function homeWanted() {
        return !!(APL.wallpapers && APL.wallpapers.isVideo && APL.wallpapers.isVideo()) && !sys.PREVIEW_NO_VIDEO &&
               document.visibilityState !== "hidden" && !active && !APL.ccOverlay &&
               !(APL.trailer && APL.trailer.playing && APL.trailer.playing());
    }
    function homeCheck() {
        var want = homeWanted();
        if (want && !home.on && now() >= home.pausedAt) {
            if (!home.el) homeBuild();
            home.on = true;
            home.el.classList.add("is-on");
            homeNext();
        } else if (!want && home.on) {
            homeStop();
        }
    }
    setInterval(homeCheck, 2000);
    document.addEventListener("visibilitychange", homeCheck);
    APL.homeAerial = { check: homeCheck, isOn: function () { return home.on; } };
})(window);
