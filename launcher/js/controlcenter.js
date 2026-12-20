/* ============================================================
   controlcenter.js — Control Center in the style of tvOS 26 / 27.

   Glass tiles float at the top right, over the Home Screen:
     Sleep (large square) · Wi-Fi · Do Not Disturb
     Audio (sound output: screen, AirPods…) · Sleep Timer
     ○ Game Mode (direct)  ○ Accessibility  ○ AirPlay and iPhone  ○ Sources
     Brightness (real, through Vetro)
     Screen Saver · Settings
   "Audio" opens the list of outputs: the screen's speakers and paired
   Bluetooth devices (AirPods, headphones, speakers), connected with one
   click, and the search to pair new ones, right here.
   "AirPlay and iPhone" explains screen mirroring and the iPhone as a
   remote.

   Opening: Play/Pause, holding Home or the red button (C on the keyboard
   in the preview). Closing: the same button or Back.
   ============================================================ */
(function (global) {
    "use strict";

    var APL = global.APL, sys = APL.sys, K = APL.KEY;
    var P = APL.platform;             // another TV system (js/webos-settings.js on LG): its own sound outputs and AirPlay
    var CC = !!(P && P.ccOverlay);    // drawn over the app in front (LG's Guide button): only this panel on the page
    /* The slider: the screen's brightness, or what the TV system puts there instead (LG keeps its picture
       settings from apps: the volume there) */
    var SLIDER = (P && P.ccSlider) || { id: "backlight", icon: "sun", title: APL.t("Brightness") };
    var root, panel, timeEl, avatarEl, viewport, body, captionEl, nav;
    var items = [], view = "main", lastMainIndex = 1, scrollY = 0;
    var isOpen = false;

    var TIMERS = [0, 15, 30, 60, 90, 120];
    var ALL = APL.t("All Settings"), CNX = ALL + " › " + APL.t("Connection");

    function el(tag, cls, html) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (html !== undefined) e.innerHTML = html;
        return e;
    }

    function samsung(path, hint) {
        return function () {
            sys.openSamsungSettings(path).then(function () {
                close();
                APL.toast(hint || APL.t("Samsung settings opened — {path}", { path: path }), true);
            }, function (e) { APL.toast(e.message); });
        };
    }
    function openSettings(section) {
        return function () {
            close();
            if (CC) { P.toLauncher(section ? "settings:" + section : "settings"); return; }     // over the apps (webos.js)
            APL.settings.open(section);
        };
    }
    /* A page of the launcher: over the apps (LG's Guide button, webos.js), the launcher is put in front for it */
    function inLauncher(action, here) {
        return function () { close(); if (CC) P.toLauncher(action); else here(); };
    }

    function remaining() {
        var at = sys.pref("sleepAt");
        if (!at) return APL.t("Not set");
        return Math.max(1, Math.round((at - Date.now()) / 60000)) + " min";
    }

    /* ---------- Bluetooth (AirPods, headphones, speakers) ----------
       The screen has no BlueZ on D-Bus: the list, the search and pairing go through
       the Tizen API (tizen.bluetooth), the sound connection through Samsung's Bluetooth
       manager (root command through Vetro). */
    var BT_MGR = "gdbus call --system --dest com.samsung.tv.bt.connectionmanager --object-path /com/samsung/tv/bt/connectionmanager --method ";
    var BT_ADDR = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i;
    var AUDIO_NAME = /airpods|beats|buds|casque|headphone|headset|écouteur|ecouteur|enceinte|speaker|soundbar|barre de son|sony|bose|jbl|marshall|sennheiser/i;
    var PHONE_NAME = /airpods|buds|casque|headphone|headset|écouteur|ecouteur|beats/i;
    var bt = { list: null, at: 0, failed: false, busy: false };
    var scan = { on: false, found: {}, pairing: null };
    var keepFocus = false;                     // after a connection: focus stays on the same row

    // PC preview: examples (not real devices)
    var MOCK_BT = [
        { address: "mock1", name: "AirPods Pro", kind: "headphones", connected: false, battery: 95 },
        { address: "mock2", name: APL.t("Soundbar"), kind: "speaker", connected: false, battery: null }
    ];
    var MOCK_SCAN = [{ address: "mock3", name: APL.t("Demo AirPods"), kind: "headphones" }];

    function adapter() {
        try { return global.tizen.bluetooth.getDefaultAdapter(); } catch (e) { return null; }
    }

    /* Bluetooth class: 4 = audio and video; 1, 2 and 6 = headset, hands-free kit, headphones. */
    function kindOf(d) {
        var cls = d.deviceClass || {}, name = d.name || "";
        if (PHONE_NAME.test(name) || (cls.major === 4 && (cls.minor === 1 || cls.minor === 2 || cls.minor === 6))) return "headphones";
        if (cls.major === 4 || AUDIO_NAME.test(name)) return "speaker";
        return null;                                         // sound only (not controllers, keyboards…)
    }
    function devOf(d) {
        return { address: d.address, name: d.name || APL.t("Bluetooth device"), kind: kindOf(d),
                 connected: !!d.isConnected, bonded: !!d.isBonded, battery: null };
    }

    function btRefresh(force) {
        if (sys.PREVIEW) { bt.list = MOCK_BT; bt.failed = false; return Promise.resolve(bt.list); }
        if (!force && bt.list && Date.now() - bt.at < 15000) return Promise.resolve(bt.list);
        return new Promise(function (resolve, reject) {
            var a = adapter();
            if (!a) { reject(new Error("unavailable")); return; }
            a.getKnownDevices(resolve, reject);
        }).then(function (list) {
            // Paired devices only: the screen's list also keeps those seen during a search
            bt.list = list.map(devOf).filter(function (d) { return d.kind && d.bonded; });
            bt.at = Date.now(); bt.failed = false;
            // Who receives the sound: Samsung's manager knows, not Tizen's "isConnected"
            return sys.exec(BT_MGR + "org.tizen.btapp.ApiInterface.get_connected_bt_speaker_info 2>&1").then(function (r) {
                var on = String(r.output || "").toUpperCase();
                bt.list.forEach(function (d) { d.connected = on.indexOf(d.address.toUpperCase()) !== -1; });
                return bt.list;
            }, function () { return bt.list; });
        }).catch(function () { bt.failed = true; bt.list = bt.list || []; return bt.list; });
    }

    /* Waits for the device to reach the wanted state: Bluetooth answers within a few seconds. */
    function btWait(address, connected, tries) {
        return btRefresh(true).then(function () {
            var now = (bt.list || []).filter(function (d) { return d.address === address; })[0];
            if (!!(now && now.connected) === connected || tries <= 0) return now;
            return new Promise(function (r) { setTimeout(r, 1500); }).then(function () { return btWait(address, connected, tries - 1); });
        });
    }

    function btDone() {
        bt.busy = false;
        if (isOpen && view === "audio") { keepFocus = true; render(); keepFocus = false; }
    }

    function btConnect(dev) {
        bt.busy = true;
        APL.toast(APL.t("Connecting to “{name}”…", { name: dev.name }), true);
        // replace_current_bluetooth_speaker returns 0 but does nothing when no device is already connected
        var failed = null;
        sys.exec(BT_MGR + "org.tizen.btapp.ApiInterface.buds_switching_connect " + dev.address + " 2>&1").catch(function (e) { failed = e; }).then(function () {
            // The order never reached the screen (Vetro, its bridge): waiting for the device would only blame it
            return failed ? null : btWait(dev.address, true, 10);
        }).then(function (now) {
            if (now && now.connected) APL.toast(APL.t("Sound on “{name}”", { name: now.name }), true);
            /* A soundbar on HDMI (ARC, eARC) already plays the sound without Bluetooth: "isn't responding" read like an
               error while the sound came out of it (Reddit, a Q soundbar on Tizen 6.0) */
            else if (failed) APL.toast(APL.t("Couldn't switch the sound: {error}", { error: failed.message || "?" }));
            else if (dev.kind === "speaker") APL.toast(APL.t("“{name}” didn't connect over Bluetooth. A soundbar on HDMI (ARC) plays the sound without it: check the TV's Sound Output.", { name: dev.name }));
            else APL.toast(APL.t("“{name}” isn't responding: open the case or turn on the headphones, then try again.", { name: dev.name }));
            btDone();
        });
    }

    function btDisconnect(dev) {
        bt.busy = true;
        APL.toast(APL.t("Disconnecting “{name}”…", { name: dev.name }), true);
        // buds_switching_disconnect returns 12 and disconnects nothing
        sys.exec(BT_MGR + "org.tizen.btapp.ApiInterface.disconnect_last_btspk_list 2>&1").catch(function () {}).then(function () {
            return btWait(dev.address, false, 6);
        }).then(function (now) {
            if (now && now.connected) APL.toast(APL.t("“{name}” is still connected: try again in a moment.", { name: dev.name }));
            else APL.toast(APL.t("Sound on the screen's speakers"), true);
            btDone();
        });
    }

    function btToggle(dev) {
        if (bt.busy) return;
        if (sys.PREVIEW) {
            MOCK_BT.forEach(function (d) { d.connected = d === dev ? !d.connected : false; });
            APL.toast(dev.connected ? APL.t("Sound on “{name}”", { name: dev.name }) : APL.t("“{name}” disconnected", { name: dev.name }), true);
            render(); return;
        }
        if (!BT_ADDR.test(dev.address)) return;
        if (dev.connected) btDisconnect(dev); else btConnect(dev);
    }

    /* Forget a device (long press on its row): it will need to be paired again. */
    function btForget(dev) {
        if (!dev || sys.PREVIEW) return;
        APL.alert({
            title: APL.t("Forget “{name}”?", { name: dev.name }),
            message: APL.t("You'll need to pair it again to use it."),
            buttons: [
                { label: APL.t("Cancel") },
                { label: APL.t("Forget"), destructive: true, run: function () {
                    var a = adapter();
                    if (!a) return;
                    a.destroyBonding(dev.address, function () {
                        APL.toast(APL.t("“{name}” forgotten", { name: dev.name }), true);
                        btRefresh(true).then(function () { if (isOpen && view === "audio") render(); });
                    }, function (e) { APL.toast(APL.t("Couldn't forget this device: {error}", { error: e.message })); });
                } }
            ],
            focus: 0
        });
    }

    /* ---------- search and pairing, right here ---------- */
    function paintPair() { if (isOpen && view === "pair") render(); }

    function scanStop() {
        if (!scan.on) return;
        scan.on = false;
        var a = adapter();
        if (a) { try { a.stopDiscovery(function () {}, function () {}); } catch (e) {} }
    }

    function scanStart() {
        scan.found = {};
        if (sys.PREVIEW) {
            scan.on = false;
            MOCK_SCAN.forEach(function (d) { scan.found[d.address] = d; });
            paintPair();
            return;
        }
        var a = adapter();
        if (!a) { APL.toast(APL.t("Bluetooth unavailable on this screen")); return; }
        function ended() { scan.on = false; paintPair(); }
        try {
            scan.on = true;
            a.discoverDevices({
                onstarted: function () { paintPair(); },
                ondevicefound: function (d) {
                    if (d.isBonded || !d.name) return;               // already paired: it is in the Audio list
                    var dev = devOf(d);
                    if (!dev.kind || scan.found[dev.address]) return;
                    scan.found[dev.address] = dev;
                    paintPair();
                },
                ondevicedisappeared: function () {},
                onfinished: ended
            }, function (e) { ended(); APL.toast(APL.t("Search failed: {error}", { error: e.message })); });
        } catch (e) { ended(); APL.toast(APL.t("Search failed: {error}", { error: e.message })); }
    }

    function btPair(dev) {
        if (scan.pairing) return;
        if (sys.PREVIEW) { APL.toast(APL.t("Preview: “{name}” would be paired", { name: dev.name }), true); return; }
        var a = adapter();
        if (!a || !BT_ADDR.test(dev.address)) return;
        scan.pairing = dev.address;
        scanStop();
        APL.toast(APL.t("Pairing “{name}”…", { name: dev.name }), true);
        try {
            a.createBonding(dev.address, function (d) {
                scan.pairing = null;
                var done = devOf(d);
                APL.toast(APL.t("“{name}” is paired", { name: done.name }), true);
                btRefresh(true).then(function () {
                    if (isOpen && view === "pair") show("audio");
                    btConnect(done);
                });
            }, function (e) {
                scan.pairing = null;
                APL.toast(APL.t("“{name}” couldn't be paired: put it back in pairing mode, then try again. ({error})", { name: dev.name, error: e.message }));
                paintPair();
            });
        } catch (e) {
            scan.pairing = null;
            APL.toast(APL.t("Pairing failed: {error}", { error: e.message }));
        }
    }

    /* ---------- Game Mode ---------- */
    var gameState = { on: false, pending: false, busy: false };
    function gameRefresh() {
        return sys.game.get().then(function (g) {
            gameState.on = g.on;
            gameState.pending = !!g.pending;
            if (isOpen && view === "main") refresh();
        }, function () {});
    }
    function gameToggle() {
        if (gameState.busy) return;
        gameState.busy = true;
        var want = !gameState.on;
        APL.toast(want ? APL.t("Turning on Game Mode…") : APL.t("Turning off Game Mode…"), true);
        sys.game.set(want).then(function (g) {
            gameState.busy = false;
            gameState.on = g.on;
            gameState.pending = !!g.pending;
            if (g.pending) APL.toast(APL.t("Game Mode requested: it will turn on as soon as you switch to HDMI or USB-C"), true);
            else APL.toast(g.on ? APL.t("Game Mode on") : APL.t("Game Mode off"), true);
            if (isOpen) refresh();
            // Game Mode has its own brightness: the slider picks up the screen's
            nav.tiles.forEach(function (t) {
                if (t._item.type === "backlight") sys.tvItem(SLIDER.id).then(function (m) { if (m) drawBacklight(t, m.value, m); }, function () {});
            });
        }, function (e) {
            gameState.busy = false;
            APL.toast(e.message);
        });
    }

    /* ---------- Adaptive Picture (Samsung's "Intelligent Mode" brightness) ----------
       The screen dims or brightens the picture with the light in the room. Asked on Reddit: too bright in the
       morning, so it went on in Samsung's menus every day, then off later. The same AV service setting as
       Settings › Picture › Adaptive Picture (system.js NATIVE.adaptive), read back after each change. */
    var adaptState = { on: false, known: false, busy: false };
    function adaptRefresh() {
        if (!sys.native) return Promise.resolve();
        return sys.native.get("adaptive").then(function (v) {
            adaptState.on = v === 1;
            adaptState.known = true;
            if (isOpen && view === "main") refresh();
        }, function () { adaptState.known = false; });
    }
    function adaptToggle() {
        if (adaptState.busy) return;
        adaptState.busy = true;
        var want = adaptState.on ? 0 : 1;
        sys.native.set("adaptive", want).then(function (v) {
            adaptState.busy = false;
            adaptState.on = v === 1;
            adaptState.known = true;
            APL.toast(adaptState.on ? APL.t("Adaptive Picture on") : APL.t("Adaptive Picture off"), true);
            if (isOpen) refresh();
            // The brightness follows the room now: the slider shows what the screen chose
            nav.tiles.forEach(function (t) {
                if (t._item.type === "backlight") sys.tvItem(SLIDER.id).then(function (m) { if (m) drawBacklight(t, m.value, m); }, function () {});
            });
        }, function (e) {
            adaptState.busy = false;
            APL.toast(e.message);
        });
    }

    function speakersToTv() {
        var on = (bt.list || []).filter(function (d) { return d.connected; });
        if (!on.length) { APL.toast(APL.t("Sound is already coming from the screen"), true); return; }
        on.forEach(btToggle);
    }

    function outputName() {
        if (P && P.ccOutputName) return P.ccOutputName();
        var on = (bt.list || []).filter(function (d) { return d.connected; })[0];
        return on ? on.name : APL.t("TV Speakers");
    }

    /* ---------- views ---------- */
    function mainItems() {
        var list = samsungItems();
        // Another platform keeps the tiles it can do (android.js: no Game Mode, AirPlay, Sources or brightness)
        return APL.platform && APL.platform.ccItems ? APL.platform.ccItems(list) : list;
    }
    function samsungItems() {
        return [
            { cls: "big", icon: "power", title: APL.t("Sleep"),
              select: function () { sys.sleepNow().catch(function (e) { APL.toast(e.message); }); } },
            { cls: "pill", icon: "wifi", title: "Wi-Fi", tint: "#0a84ff",
              sub: function () { var n = sys.network(); return n.connected ? (n.type === "Wi-Fi" ? n.ssid : n.type) : APL.t("Disconnected"); },
              on: function () { return sys.network().connected; }, select: openSettings(APL.t("Connection")) },
            { cls: "pill", icon: "moon", title: APL.t("Do Not Disturb"), tint: "#5e5ce6",
              sub: function () { return sys.pref("dnd") ? APL.t("On") : APL.t("Off"); },
              on: function () { return sys.pref("dnd"); },
              select: function () { sys.setPref("dnd", !sys.pref("dnd")); if (P && P.ccChanged) P.ccChanged(); } },
            { cls: "pill", icon: "airplayAudio", title: APL.t("Audio"), sub: outputName, select: function () { show("audio"); } },
            { cls: "pill", icon: "timer", title: APL.t("Sleep Timer"), tint: "#ff9f0a", sub: remaining,
              on: function () { return !!sys.pref("sleepAt"); },
              select: function () {
                  var i = TIMERS.indexOf(sys.pref("sleepTimer"));
                  var next = TIMERS[(i + 1) % TIMERS.length];
                  sys.armSleepTimer(next);
                  if (P && P.ccChanged) P.ccChanged();
                  APL.toast(next ? APL.t("Going to sleep in {n} min", { n: next }) : APL.t("Sleep Timer off"), true);
              } },
            { cls: "round", icon: "gamepad", title: APL.t("Game Mode"), tint: "#30d158",
              sub: function () { return gameState.pending ? APL.t("When you switch to HDMI or USB-C") : gameState.on ? APL.t("On") : APL.t("Off"); },
              on: function () { return gameState.on; }, select: gameToggle },
            { cls: "round", icon: "access", title: APL.t("Accessibility"), select: openSettings(APL.t("General & Privacy")) },
            { cls: "round", icon: "airplay", title: APL.t("AirPlay and iPhone"), select: function () { show("airplay"); } },
            // (1.3.16) Back in Sources comes back here, on Sources, instead of the Home Screen
            { cls: "round", icon: "source", title: APL.t("Sources"),
              select: function () { var at = nav.index; close(); APL.openSources({ back: function () { open(at); } }); } },
            { cls: "slider", type: "backlight", icon: SLIDER.icon, title: SLIDER.title },
            { cls: "pill", icon: "photo", title: APL.t("Screensaver"), sub: function () { return APL.t("Start"); },
              select: inLauncher("screensaver", function () { if (APL.screensaver) APL.screensaver.start(); }) },
            { cls: "pill", icon: "gear", title: APL.t("Settings"), sub: function () { return APL.t("All settings"); },
              select: openSettings() },
            { cls: "round", icon: "search", title: APL.t("Search"), start: true,
              select: inLauncher("search", function () { if (APL.search) APL.search.open(); }) }
        ].concat(P ? [] : [
            // Samsung only (the AV service), next to Search: the four circles above are a full row
            { cls: "round", icon: "eye", title: APL.t("Adaptive Picture"), tint: "#ffd60a",
              sub: function () { return !adaptState.known ? APL.t("Unavailable") : adaptState.on ? APL.t("On") : APL.t("Off"); },
              on: function () { return adaptState.on; }, select: adaptToggle }
        ]);
    }

    function audioItems() {
        if (P && P.ccAudioItems) return P.ccAudioItems(function () { if (isOpen && view === "audio") render(); });
        var list = bt.list || [], out = [{ cls: "head", title: APL.t("Audio") }];
        var phones = list.filter(function (d) { return d.kind === "headphones"; });
        var speakers = list.filter(function (d) { return d.kind === "speaker"; });
        var any = list.some(function (d) { return d.connected; });
        function devRow(d) {
            return { cls: "row", icon: d.kind === "headphones" ? "headphones" : "speaker", title: d.name,
                     sub: function () { return (d.connected ? APL.t("Connected") : APL.t("Not connected")) + (d.battery != null ? " · " + d.battery + " %" : ""); },
                     check: function () { return d.connected; }, select: function () { btToggle(d); },
                     hold: function () { btForget(d); } };
        }
        if (phones.length) {
            out.push({ cls: "section", title: APL.t("Headphones") });
            phones.forEach(function (d) { out.push(devRow(d)); });
        }
        out.push({ cls: "section", title: APL.t("Speakers") });
        out.push({ cls: "row", icon: "display", title: APL.t("TV Speakers"), sub: function () { return APL.t("Samsung screen"); },
                   check: function () { return !any; }, select: speakersToTv });
        speakers.forEach(function (d) { out.push(devRow(d)); });
        out.push({ cls: "section", title: bt.failed ? APL.t("Bluetooth list unavailable") : APL.t("Other Devices") });
        out.push({ cls: "row", icon: "bluetooth", title: APL.t("Pair AirPods or Headphones…"),
                   sub: function () { return APL.t("Searches for nearby devices"); },
                   select: function () { show("pair"); } });
        return out;
    }

    function pairItems() {
        var out = [{ cls: "head", title: APL.t("Pair a Device") }];
        var found = Object.keys(scan.found).map(function (k) { return scan.found[k]; });
        out.push({ cls: "section", title: scan.on ? APL.t("Searching…") : APL.t("Devices Found") });
        found.forEach(function (d) {
            out.push({ cls: "row", icon: d.kind === "headphones" ? "headphones" : "speaker", title: d.name,
                       sub: function () { return scan.pairing === d.address ? APL.t("Pairing…") : APL.t("OK to pair"); },
                       select: function () { btPair(d); } });
        });
        if (!found.length && !scan.on) {
            out.push({ cls: "row", icon: "bluetooth", title: APL.t("No Devices Found"),
                       sub: function () { return APL.t("Make sure it's in pairing mode"); } });
        }
        out.push({ cls: "section", title: APL.t("AirPods: case open, button on the back held down") });
        out.push({ cls: "row", icon: "bluetooth", title: scan.on ? APL.t("Searching…") : APL.t("Search Again"),
                   sub: function () { return APL.t("Takes a few dozen seconds"); },
                   select: function () { if (!scan.on) scanStart(); } });
        return out;
    }

    function airplayItems() {
        if (P && P.ccAirplayItems) return P.ccAirplayItems();
        return [
            { cls: "head", title: APL.t("AirPlay and iPhone") },
            { cls: "section", title: APL.t("From iPhone") },
            { cls: "row", icon: "split", title: APL.t("Mirror the Screen"),
              sub: function () { return APL.t("Control Center › Screen Mirroring › this screen"); } },
            { cls: "row", icon: "airplay", title: APL.t("Send a Video or Photos"),
              sub: function () { return APL.t("AirPlay button in the app, then choose this screen"); } },
            { cls: "row", icon: "remote", title: APL.t("iPhone as a Remote"),
              sub: function () { return APL.t("Home app: add the screen, then Control Center › Remote"); } },
            { cls: "row", icon: "lock", title: APL.t("Connection Code"),
              sub: function () { return APL.t("The screen shows it when the iPhone connects · set it in: Require Code"); },
              select: samsung(CNX + " › " + APL.t("Apple AirPlay Settings") + " › " + APL.t("Require Code")) },
            { cls: "section", title: APL.t("On the Screen") },
            { cls: "row", icon: "gear", title: APL.t("AirPlay and HomeKit Settings"),
              sub: function () { return APL.t("Screen name, passcode, HomeKit"); },
              select: samsung(CNX + " › " + APL.t("Apple AirPlay Settings")) }
        ];
    }

    function show(v) {
        if (view === "main") lastMainIndex = nav.index;
        view = v;
        if (v === "audio") { render(); btRefresh(true).then(function () { if (isOpen && view === "audio") render(); }); return; }
        render();
        if (v === "pair") scanStart();
    }

    /* ---------- rendering ---------- */
    /* A tile's content is written without touching its glass. innerHTML also wiped
       the pane glass.js lays in each tile, and the Control Center redraws every
       tile every 15 s and after each OK: all the buttons showed their plain fill
       until their panes came back, half a second on the M8. Content that has not
       changed is not written at all. */
    function fill(t, html) {
        if (t.__html === html) return;
        t.__html = html;
        var panes = [], i;
        for (i = 0; i < t.children.length; i++) {
            if (t.children[i].classList.contains("cg__glass")) panes.push(t.children[i]);
        }
        t.innerHTML = html;
        for (i = panes.length - 1; i >= 0; i--) t.insertBefore(panes[i], t.firstChild);
    }

    function draw(it, t) {
        if (it.cls === "avatar") return;
        var on = it.on && it.on();
        t.classList.toggle("is-on", !!on);
        if (it.tint) t.style.setProperty("--tint", it.tint);
        if (it.cls === "slider") { drawBacklight(t, null, null); return; }
        if (it.cls === "round") { fill(t, APL.icon(it.icon, 44, 1.9)); return; }
        if (it.cls === "big") {
            fill(t, '<span class="cc__bigico">' + APL.icon(it.icon, 92, 1.7) + '</span><span class="cc__title">' + it.title + '</span>');
            return;
        }
        var check = it.check ? '<span class="cc__check">' + (it.check() ? APL.icon("check", 30, 2.6) : "") + '</span>' : "";
        fill(t, '<span class="cc__ico">' + APL.icon(it.icon, it.cls === "row" ? 32 : 38, 2) + '</span>' +
            '<span class="cc__txt"><span class="cc__title">' + it.title + '</span>' +
            (it.sub ? '<span class="cc__sub">' + it.sub() + '</span>' : '') + '</span>' + check);
    }

    function drawBacklight(t, v, meta) {
        var pct = (v === null || !meta) ? 0 : Math.round(100 * (v - meta.min) / Math.max(1, meta.max - meta.min));
        fill(t, '<span class="cc__ico">' + APL.icon(SLIDER.icon, 38, 2) + '</span>' +
            '<span class="cc__bar"><i style="width:' + pct + '%"></i></span>' +
            '<span class="cc__val">' + (v === null ? "—" : v) + '</span>');
    }

    var renderedKey = "";
    function render() {
        var keep = nav.index;                  // Bluetooth search: the list grows, focus stays in place
        items = view === "main" ? mainItems() : view === "audio" ? audioItems() : view === "pair" ? pairItems() : airplayItems();
        /* The same tiles as last time (opening the Control Center again): they are kept and only redrawn.
           Built again, each new tile got a new glass pane to paint, about 100 ms then 2 heavy frames on an LG
           drawing in 4K. */
        var key = view + ":" + items.map(function (it) { return it.cls + "|" + (it.title || ""); }).join(",");
        if (key === renderedKey && view === "main" && body.children.length) { redraw(); return; }
        renderedKey = key;
        body.innerHTML = "";
        body.className = "cc__body cc__body--" + view;
        scrollY = 0;
        body.style.transform = "translateY(0)";
        var focusables = [], rounds = null;
        captionEl = null;
        items.forEach(function (it) {
            if (it.cls === "head") {
                var h = el("div", "cc__sheethead", APL.icon("chevron", 30, 2.6) + "<span></span>");
                h.lastChild.textContent = it.title;
                body.appendChild(h);
                return;
            }
            if (it.cls === "section") {
                var s = el("div", "cc__section");
                s.textContent = it.title;
                body.appendChild(s);
                return;
            }
            var t = el("div", "cc__t cc__t--" + it.cls);
            t._item = it;
            draw(it, t);
            if (it.cls === "round") {
                if (!rounds) { rounds = el("div", "cc__rounds"); body.appendChild(rounds); }
                if (it.start) rounds.style.justifyContent = "flex-start";      // Search sits at the left edge
                rounds.appendChild(t);
            } else {
                if (rounds && it.cls !== "round") {
                    captionEl = el("div", "cc__caption");
                    captionEl.__group = rounds;             // the circles this label names
                    body.appendChild(captionEl);
                    rounds = null;
                }
                body.appendChild(t);
            }
            focusables.push(t);
        });
        /* A row with one circle (Search sits on its own) does not need the height
           of a row of four: it stays the small button it was. */
        [].forEach.call(body.querySelectorAll(".cc__rounds"), function (r) {
            if (r.children.length === 1) r.classList.add("cc__rounds--solo");
        });
        /* A round row can be the last group (Search sits on its own): it needs
           its caption all the same, since the circles carry no label. */
        if (rounds) {
            captionEl = el("div", "cc__caption");
            captionEl.__group = rounds;
            body.appendChild(captionEl);
        }
        focusables.forEach(function (t) {
            if (t._item.type === "backlight") {
                sys.tvItem(SLIDER.id).then(function (m) {
                    if (m) drawBacklight(t, m.target !== undefined ? m.target : m.value, m);
                }, function () {});
            }
        });
        if (view === "main") {
            // The avatar at the top right: the household's profiles
            avatarEl._item = { cls: "avatar", title: APL.t("Profiles"),
                               select: inLauncher("profiles", function () { if (APL.profilesUI) APL.profilesUI.open(); }) };
            focusables.unshift(avatarEl);
        }
        nav.setTiles(focusables);
        var start = view === "main" ? Math.min(lastMainIndex, focusables.length - 1) : 0;
        // Audio sub-panel: the connected device first, as on tvOS
        if (view === "audio" && !keepFocus) focusables.forEach(function (t, i) { if (t._item.check && t._item.check() && !start) start = i; });
        if (view === "pair" || keepFocus) start = Math.min(keep || 0, focusables.length - 1);
        nav.focus(start);
        paintCaption(nav.current());
        /* The new tiles get their glass in this same frame: waiting for glass.js
           to notice them showed their plain fill for a moment as the panel opened. */
        if (APL.glass && APL.glass.paint) APL.glass.paint(true);
    }
    /* render() with the tiles already there: each one gets its fresh item and is drawn again */
    function redraw() {
        var tiles = [].slice.call(body.querySelectorAll(".cc__t")), focusables = [], k = 0;
        items.forEach(function (it) {
            if (it.cls === "head" || it.cls === "section") return;
            var t = tiles[k++];
            if (!t) return;
            t._item = it;
            draw(it, t);
            focusables.push(t);
            if (it.type === "backlight") {
                sys.tvItem(SLIDER.id).then(function (m) {
                    if (m) drawBacklight(t, m.target !== undefined ? m.target : m.value, m);
                }, function () {});
            }
        });
        focusables.unshift(avatarEl);
        scrollY = 0;
        body.style.transform = "translateY(0)";
        nav.setTiles(focusables);
        nav.focus(Math.min(lastMainIndex, focusables.length - 1));
        paintCaption(nav.current());
        if (APL.glass && APL.glass.paint) APL.glass.paint(true);
    }

    function captionOf(it) {
        if (!it || it.cls !== "round") return "";
        return it.sub ? it.title + " · " + it.sub() : it.title;
    }

    /* The round buttons carry no label of their own, so the row under them does.
       There is more than one round row (Game Mode… Sources, then Search), so the
       label is written on the caption that belongs to the focused circle's row
       and every other one is left empty. */
    function paintCaption(t) {
        var caps = body ? body.querySelectorAll(".cc__caption") : [], i, g, on, span, text;
        for (i = 0; i < caps.length; i++) {
            g = caps[i].__group;
            on = !!(t && g && g.contains(t));
            text = on ? captionOf(t._item) : "";
            span = caps[i].firstChild;
            if (!span || span.nodeType !== 1) { caps[i].textContent = ""; span = el("span", "cc__captext"); caps[i].appendChild(span); }
            if (span.textContent !== text) span.textContent = text;
            if (on) underCircle(caps[i], span, t);
        }
    }
    /* (1.3.16) The label under the focused circle, not in the middle of its row: with two circles (Accessibility and
       Sources on Android TV) "Sources" sat between the two. Kept inside the row's width. Measured in layout space,
       as ensureVisible does: the panel slides on a transform. */
    function underCircle(cap, span, t) {
        function left(node) { var x = 0; while (node && node !== body) { x += node.offsetLeft; node = node.offsetParent; } return x; }
        var dx = (left(t) + t.offsetWidth / 2) - (left(cap) + cap.offsetWidth / 2);
        var room = Math.max(0, (cap.offsetWidth - span.offsetWidth) / 2);
        dx = Math.max(-room, Math.min(room, dx));
        span.style.left = Math.round(dx) + "px";
    }

    function refresh() {
        nav.tiles.forEach(function (t) { if (t._item.type !== "backlight") draw(t._item, t); });
        paintCaption(nav.current());
        var d = new Date(), h = d.getHours(), m = ((d.getMinutes()) < 10 ? "0" : "") + d.getMinutes();
        timeEl.textContent = sys.pref("clock24") ? ((h) < 10 ? "0" : "") + h + ":" + m : ((h % 12) || 12) + ":" + m;
        if (APL.profilesUI) APL.profilesUI.paint(avatarEl, sys.profiles.current());
    }

    /* Keep the focused tile and the caption under it inside the panel. The panel's
       own viewport is the only measure that matters: 900 was a guess, and offsetTop
       is a page coordinate, so the row scrolled up for a tile that was already on
       screen (Search sits at y 898 in a 1080 screen). */
    /* Measured in layout space, not with getBoundingClientRect: the body slides
       on a 260 ms transform, and a rect taken halfway through it reports a
       place the tile never was — two quick presses read the tile mid-slide and
       the panel scrolled past it. offsetTop and clientHeight ignore transforms,
       so the two compare directly, with no scale to divide by. */
    function ensureVisible(t) {
        if (!viewport || !body) return;
        function layoutTop(node) {
            var y = 0;
            while (node) { y += node.offsetTop; node = node.offsetParent; }
            return y;
        }
        var pad = 8;
        var top = layoutTop(t) - layoutTop(body);
        var holder = t.parentNode, next = holder && holder.nextElementSibling;
        var cap = (next && next.classList && next.classList.contains("cc__caption")) ? next.offsetHeight : 0;
        /* Both cases are in screen space: the tile sits at top + scrollY, and the
           scroll has to move it there, not by the distance it is off by. */
        var view = viewport.clientHeight, bottom = top + scrollY + t.offsetHeight + cap;
        if (bottom > view - pad) scrollY -= bottom - (view - pad);
        else if (top + scrollY < pad) scrollY = pad - top;
        var least = Math.min(0, view - body.scrollHeight);
        if (scrollY > 0) scrollY = 0;
        if (scrollY < least) scrollY = least;
        body.style.transform = "translateY(" + scrollY + "px)";
    }

    function buildDom() {
        root = el("section", "cc");
        root.appendChild(el("div", "cc__dim"));
        panel = el("div", "cc__panel");
        var head = el("header", "cc__head");
        timeEl = el("div", "cc__time");
        var icons = el("div", "cc__heads");
        icons.appendChild(el("span", "cc__headico", APL.icon("sliders", 28, 2)));
        avatarEl = el("span", "cc__avatar");
        icons.appendChild(avatarEl);
        head.appendChild(timeEl); head.appendChild(icons);
        viewport = el("div", "cc__viewport");
        body = el("div", "cc__body");
        viewport.appendChild(body);
        panel.appendChild(head); panel.appendChild(viewport);
        root.appendChild(panel);
        document.body.appendChild(root);

        nav = new APL.Nav({
            onFocus: function (i, t) {
                ensureVisible(t);
                paintCaption(t);
            },
            onSelect: function (i, t) {
                var it = t._item;
                if (it.type === "backlight") {
                    sys.tvItem(SLIDER.id).then(function (m) { if (!m || !m.writable) APL.toast(APL.t("Brightness unavailable right now")); },
                                                 function (e) { APL.toast(e.message); });
                    return;
                }
                if (it.select) it.select();
                if (isOpen && nav.tiles.indexOf(t) !== -1) refresh();
            },
            canHold: function (i) { var t = nav.tiles[i]; return !!(t && t._item && t._item.hold); },
            onLongPress: function (i, t) { if (t._item.hold) t._item.hold(); },
            onBack: function () {
                if (view === "pair") { scanStop(); show("audio"); return; }
                if (view !== "main") { view = "main"; render(); return; }
                close();
                if (P && P.ccBack) P.ccBack();          // LG: back to the app it was opened over (webos.js)
            },
            onKey: function (code) {
                var t = nav.current(), it = t && t._item;
                if (it && it.type === "backlight" && (code === K.LEFT || code === K.RIGHT)) {
                    sys.tvAdjust(SLIDER.id, code === K.RIGHT ? 2 : -2, function (v, meta) { drawBacklight(t, v, meta); })
                        .catch(function (e) { APL.toast(e.message); });
                    return true;
                }
                return false;
            }
        });
    }

    function open(at) {
        /* Read again: on Android the platform layer (android.js) is loaded after this file, and the Samsung-only
           tiles (Adaptive Picture) showed there as Unavailable */
        P = APL.platform;
        if (!root) buildDom();
        global.clearTimeout(goneAt);
        root.classList.remove("is-gone");
        view = "main";
        // Wi-Fi (after the avatar and Sleep): never "Sleep" by mistake; (1.3.16) or the tile it was left on (Sources)
        lastMainIndex = typeof at === "number" && at >= 0 ? at : 2;
        render();
        refresh();
        root.classList.add("is-open");
        document.body.classList.add("has-cc");
        APL.pushNav(nav);
        isOpen = true;
        btRefresh(false).then(function () { if (isOpen && view === "main") refresh(); });
        gameRefresh();
        if (!P) adaptRefresh();
        sys.readSleepTimer().then(function () { if (isOpen && view === "main") refresh(); });
    }

    function close() {
        if (!isOpen) return;
        scanStop();
        root.classList.remove("is-open");
        document.body.classList.remove("has-cc");
        APL.popNav(nav);
        isOpen = false;
        /* LG: out of the page once its panel has gone, with its 54 layers (launcher.css is-gone) */
        global.clearTimeout(goneAt);
        goneAt = global.setTimeout(function () { if (!isOpen) root.classList.add("is-gone"); }, 450);
        if (CC && P.ccQuit) P.ccQuit();          // over the apps: the window goes with it
    }

    var goneAt = 0;
    setInterval(function () { if (isOpen) refresh(); }, 15000);

    APL.controlCenter = {
        open: open, close: close, isOpen: function () { return isOpen; },
        toggle: function () { if (isOpen) close(); else open(); },
        openAirPlay: function () { open(); show("airplay"); },
        openAudio: function () { open(); show("audio"); }
    };
})(window);
