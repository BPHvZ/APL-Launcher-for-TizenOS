/* ============================================================
   APL Launcher's helper on LG TVs (webOS JS service com.knikt.apllauncher.service).

   What a Developer Mode app may not do through luna (list the installed apps,
   read the app in front, set the volume, change input, turn the TV off…), the
   TV's own remote-control API does (ssap.js): the TV asks once, on screen,
   whether to allow it. This service holds that connection for the launcher
   and relays its requests; the launcher keeps the key the TV gives.

   It only answers APL Launcher itself (the caller's app id is checked), and
   stays awake while the launcher listens to it or a sleep timer runs (webOS
   stops idle services after a few seconds).

   Methods (luna://com.knikt.apllauncher.service/…):
     connect   {key, subscribe}  -> {state, key?} now and at each change
     request   {uri, payload}    -> {payload}           one SSAP request
     subscribe {uri, payload, subscribe:true} -> {payload}… an SSAP subscription
     button    {name}            -> {}                  a remote button (HOME, BACK…)
     sleep     {minutes}         -> {at}                turns the TV off later (0: cancel)
     status    {}                -> state, sleep timer, versions, the last steps
     devmode   {extend}          -> {hours} left in Developer Mode, renewed below 960 h
     luna      {uri, payload}    -> {payload}           on a rooted TV only, a short list of LG's own calls
     memory    {}                -> {kb}                memory available, swap included
     home      {apl?}            -> state, or Home to APL Launcher / LG's Home (rooted TV)
   and the apps' icons and backgrounds on http://127.0.0.1:8767 (below).
   ============================================================ */
"use strict";

var Service = require("webos-service");
var os = require("os");
var fs = require("fs");
var http = require("http");
var https = require("https");
var ssap = require("./ssap.js");
var pkg = require("./package.json");

var ID = "com.knikt.apllauncher.service", APP = "com.knikt.apllauncher";
var GUIDE = "com.webos.app.livemenu";       // LG's Guide app: a see-through page of APL Launcher on a rooted TV (webos/root/guide)
var CC_HOST = "com.webos.app.firstuse-overlay";     // where the Control Center is drawn over the apps (webos/root/cchost)
var service = new Service(ID);
var client = null, key = "";
/* The key the TV gave, kept for this boot: restarted (an update, the app manager), the service must not ask
   the TV again, which put LG's "allow this app?" question over whatever was on screen */
var KEY_FILE = "/tmp/com.knikt.apllauncher.key";
try { key = fs.readFileSync(KEY_FILE, "utf8").trim(); } catch (e) {}
function keepKey(k) { try { fs.writeFileSync(KEY_FILE, k, { mode: 384 }); } catch (e) {} }
var listeners = {}, keep = null, keepWanted = 0;
var sleepTimer = null, sleepAt = 0;

/* ---------- staying awake ---------- */
function stayAwake() {
    if (keep) return;
    try { service.activityManager.create("keepAlive", function (activity) { keep = activity; }); } catch (e) {}
}
function maybeSleep() {
    if (Object.keys(listeners).length || sleepTimer || !keep || ROOT) return;     // rooted: it watches for the Guide button
    try { service.activityManager.complete(keep, function () {}); } catch (e) {}
    keep = null;
}

/* ---------- who may call ---------- */
function caller(message) {
    var s = "";
    try { s = String(message.sender || message.senderId || ""); } catch (e) {}
    return s;
}
/* The launcher (com.knikt.apllauncher, its windows "com.knikt.apllauncher-123…"), or a developer at the
   TV's own shell (luna-send-pub). No other app gets the TV's remote API through this service. On a rooted TV,
   LG's first-use overlay app is given APL Launcher's own app info by apl-home.sh (webos/root/cchost): it shows
   the launcher's Control Center over the apps, so it may too, but only while that app info is the one in place. */
var CC_MOUNT = /\s\/usr\/palm\/applications\/com\.webos\.app\.firstuse-overlay\s/, ccOursAt = 0, ccOurs = false;
function ccHostIsOurs() {
    if (Date.now() - ccOursAt > 10000) {
        ccOursAt = Date.now();
        try { ccOurs = CC_MOUNT.test(fs.readFileSync("/proc/mounts", "utf8")); } catch (e) { ccOurs = false; }
    }
    return ccOurs;
}
function allowed(message) {
    var s = caller(message);
    if (s === APP || s.indexOf(APP + "-") === 0 || s.indexOf("com.webos.lunasendpub") === 0) return true;
    return s.indexOf(CC_HOST + "-") === 0 && ccHostIsOurs();
}
function guard(fn) {
    return function (message) {
        if (!allowed(message)) {
            message.respond({ returnValue: false, errorText: "not allowed for " + (caller(message) || "?") });
            return;
        }
        try { fn(message); } catch (e) { message.respond({ returnValue: false, errorText: String(e && e.message || e) }); }
    };
}

/* ---------- the TV's remote API ---------- */
function tv() {
    if (client) return client;
    // The TV itself, then its own network addresses (in case its remote API only listens there)
    var hosts = ["127.0.0.1"];
    try {
        var nets = os.networkInterfaces();
        Object.keys(nets).forEach(function (n) {
            (nets[n] || []).forEach(function (a) { if (a.family === "IPv4" && !a.internal) hosts.push(a.address); });
        });
    } catch (e) {}
    client = new ssap.Client({ key: key, hosts: hosts });
    client.on("key", function (k) { key = k; keepKey(k); broadcast({ state: client.state, key: k }); });
    client.on("state", function (s) { broadcast({ state: s, error: client.error || undefined }); });
    return client;
}
function broadcast(m) {
    m.returnValue = true;
    Object.keys(listeners).forEach(function (t) { try { listeners[t].respond(m); } catch (e) { delete listeners[t]; } });
}

var connect = service.register("connect", guard(function (message) {
    var p = message.payload || {};
    if (p.key && typeof p.key === "string" && p.key !== key) {
        key = p.key;
        keepKey(key);
        if (client) { client.key = key; }
    }
    var c = tv();
    if (message.isSubscription) {
        listeners[message.uniqueToken] = message;
        stayAwake();
    }
    message.respond({ returnValue: true, subscribed: !!message.isSubscription, state: c.state, key: c.key || undefined });
    c.connect().catch(function () {});
}));
connect.on("cancel", function (message) {
    delete listeners[message.uniqueToken];
    maybeSleep();
});

service.register("request", guard(function (message) {
    var p = message.payload || {};
    if (!/^ssap:\/\//.test(String(p.uri || ""))) { message.respond({ returnValue: false, errorText: "uri must be ssap://" }); return; }
    tv().request(p.uri, p.payload || {}, p.timeout || 20000).then(function (r) {
        message.respond({ returnValue: true, payload: r });
    }, function (e) {
        message.respond({ returnValue: false, errorText: e.message, state: tv().state });
    });
}));

var subs = {};
var sub = service.register("subscribe", guard(function (message) {
    var p = message.payload || {};
    if (!message.isSubscription || !/^ssap:\/\//.test(String(p.uri || ""))) {
        message.respond({ returnValue: false, errorText: "a subscription to an ssap:// uri" });
        return;
    }
    listeners[message.uniqueToken] = message;
    stayAwake();
    subs[message.uniqueToken] = tv().subscribe(p.uri, p.payload || {}, function (payload) {
        message.respond({ returnValue: true, payload: payload });
    }, function () {
        message.respond({ returnValue: false, errorText: "connection closed", state: tv().state });
    });
}));
sub.on("cancel", function (message) {
    var end = subs[message.uniqueToken];
    if (end) end();
    delete subs[message.uniqueToken];
    delete listeners[message.uniqueToken];
    maybeSleep();
});

service.register("button", guard(function (message) {
    var name = String((message.payload || {}).name || "");
    if (!/^[A-Z0-9_]{1,24}$/i.test(name)) { message.respond({ returnValue: false, errorText: "bad button" }); return; }
    tv().button(name).then(function () { message.respond({ returnValue: true }); },
                           function (e) { message.respond({ returnValue: false, errorText: e.message }); });
}));

/* ---------- sleep timer: the launcher is in the background when it is needed ---------- */
service.register("sleep", guard(function (message) {
    var min = Math.max(0, Math.min(600, parseInt((message.payload || {}).minutes, 10) || 0));
    if (sleepTimer) { clearTimeout(sleepTimer); sleepTimer = null; }
    sleepAt = min ? Date.now() + min * 60000 : 0;
    if (min) {
        stayAwake();
        sleepTimer = setTimeout(function () {
            sleepTimer = null; sleepAt = 0;
            tv().request("ssap://system/turnOff", {}).catch(function () {});
            maybeSleep();
        }, min * 60000);
    } else {
        maybeSleep();
    }
    message.respond({ returnValue: true, at: sleepAt });
}));

service.register("status", guard(function (message) {
    var c = tv();
    message.respond({ returnValue: true, version: pkg.version, node: process.version, root: ROOT, state: c.state, error: c.error || undefined,
                      host: c.host, origin: c.origin, unsigned: c.unsigned, sleepAt: sleepAt, caller: caller(message), listeners: Object.keys(listeners).length,
                      log: ssap.log.slice(-30) });
}));

service.register("ping", function (message) { message.respond({ returnValue: true }); });

/* ---------- on a rooted TV ----------
   The Homebrew Channel's elevate-service (webos/root/) runs this service as root with every luna permission.
   The launcher then gets what LG keeps for its own menus, and only that: the picture and sound settings,
   the apps running, closing one. Nothing else is relayed. */
var ROOT = !!(process.getuid && process.getuid() === 0);
var LUNA_OK = {
    "luna://com.webos.settingsservice/getSystemSettings": 1,
    "luna://com.webos.settingsservice/getSystemSettingDesc": 1,
    "luna://com.webos.settingsservice/setSystemSettings": 1,
    "luna://com.webos.applicationManager/running": 1,
    "luna://com.webos.applicationManager/getForegroundAppInfo": 1,
    "luna://com.webos.applicationManager/closeByAppId": 1
};
var SETTINGS_OK = { picture: 1, sound: 1 };
service.register("luna", guard(function (message) {
    var p = message.payload || {}, uri = String(p.uri || ""), args = p.payload || {};
    if (!ROOT) { message.respond({ returnValue: false, errorText: "not rooted", notRooted: true }); return; }
    if (!LUNA_OK[uri]) { message.respond({ returnValue: false, errorText: "not allowed: " + uri }); return; }
    if (/\/(get|set)System/.test(uri) && !SETTINGS_OK[args.category]) { message.respond({ returnValue: false, errorText: "category not allowed" }); return; }
    var done = false;
    var timer = setTimeout(function () { if (!done) { done = true; message.respond({ returnValue: false, errorText: "no answer" }); } }, 15000);
    service.call(uri, args, function (m) {
        if (done) return;
        done = true; clearTimeout(timer);
        var r = m && m.payload || {};
        message.respond({ returnValue: true, payload: r });
    });
}));

/* Delete App (hold OK on an app): {id}. Only what LG itself lets you delete (getAppInfo: removable, not a
   system app), never APL Launcher or the Homebrew Channel. Store apps go through LG's installer, apps
   installed in Developer Mode or by the Homebrew Channel through its developer side. Answers once the app is
   really gone (getAppInfo no longer knows it), within 40 s. */
var NO_REMOVE = /^(com\.knikt\.apllauncher|org\.webosbrew\.)/;
service.register("remove", guard(function (message) {
    var id = String((message.payload || {}).id || "");
    if (!ROOT) { message.respond({ returnValue: false, errorText: "not rooted", notRooted: true }); return; }
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(id) || NO_REMOVE.test(id)) { message.respond({ returnValue: false, errorText: "not allowed" }); return; }
    var done = false;
    function answer(m) { if (done) return; done = true; message.respond(m); }
    function info(cb) {
        service.call("luna://com.webos.applicationManager/getAppInfo", { id: id }, function (m) {
            var p = m && m.payload || {};
            cb(p.returnValue !== false && p.appInfo ? p.appInfo : null);
        });
    }
    info(function (a) {
        if (!a) { answer({ returnValue: false, errorText: "not installed" }); return; }
        if (a.removable !== true || a.systemApp) { answer({ returnValue: false, errorText: "system app", system: true }); return; }
        var dev = /^\/media\/developer\//.test(String(a.folderPath || ""));
        service.call(dev ? "luna://com.webos.appInstallService/dev/remove" : "luna://com.webos.appInstallService/remove",
                     { id: id }, function () {});
        var tries = 0;
        (function check() {
            setTimeout(function () {
                info(function (still) {
                    if (!still) { answer({ returnValue: true, removed: true }); return; }
                    if (++tries < 20) check(); else answer({ returnValue: false, errorText: "still installed" });
                });
            }, 2000);
        })();
    });
}));

/* Home opens APL Launcher, or LG's own Home (webos/root/bin/apl-home.sh and apl-home-undo.sh). {} reads the
   state; {apl: true|false} switches now and for the next starts (OFF-home). The app manager restarts: the
   screen goes black a few seconds, and the launcher's page with it. */
var ROOT_DIR = "/media/developer/apl-debloat", HOME_RE = /\s\/usr\/palm\/applications\/com\.webos\.app\.home\s/;
service.register("home", guard(function (message) {
    if (!ROOT) { message.respond({ returnValue: false, errorText: "not rooted", notRooted: true }); return; }
    var p = message.payload || {}, off = ROOT_DIR + "/OFF-home", replaced = false;
    try { replaced = HOME_RE.test(fs.readFileSync("/proc/mounts", "utf8")); } catch (e) {}
    var installed = fs.existsSync(ROOT_DIR + "/apl-home.sh") && fs.existsSync(ROOT_DIR + "/apl-home-undo.sh");
    if (typeof p.apl !== "boolean") {
        message.respond({ returnValue: true, installed: installed, replaced: replaced, off: fs.existsSync(off) });
        return;
    }
    if (!installed) { message.respond({ returnValue: false, errorText: "webos/root/install.sh is not installed" }); return; }
    try {
        if (p.apl) { if (fs.existsSync(off)) fs.unlinkSync(off); }
        else fs.writeFileSync(off, "");
    } catch (e) { message.respond({ returnValue: false, errorText: e.code || String(e) }); return; }
    message.respond({ returnValue: true, apl: p.apl });
    setTimeout(function () {
        require("child_process").spawn("sh", [ROOT_DIR + (p.apl ? "/apl-home.sh" : "/apl-home-undo.sh")],
                                       { detached: true, stdio: "ignore" }).unref();
    }, 400);
}));

/* ---------- the Guide button ----------
   apl-home.sh puts a blank page in place of LG's Guide (com.webos.app.livemenu, webos/root/guide/). When the
   TV opens it, the Control Center of APL Launcher opens instead, saying which app was in front so that Back
   goes back to it. The app manager's life events tell both. Rooted TV only; OFF-guide turns it off. */
var lastApp = "", guideAt = 0;
var NOT_AN_APP = /^(com\.webos\.app\.(home|livemenu|starfish.*|.*systemui.*|quicksettings|volume.*)|com\.knikt\.apllauncher)$/;
function onLife(p) {
    var id = String(p.appId || ""), ev = String(p.event || "");
    idleLife(id, ev);
    if (ev === "foreground") {
        if (id === APP || id === "com.webos.app.home") lastApp = "";
        else if (!NOT_AN_APP.test(id)) lastApp = id;
    }
    // One press gives "launch", then "foreground" up to 2 s later: once per press, or the panel opened and closed
    if (id === GUIDE && (ev === "splash" || ev === "launch" || ev === "foreground") && Date.now() - guideAt > 4000) {
        guideAt = Date.now();
        service.call("luna://com.webos.applicationManager/closeByAppId", { id: GUIDE }, function () {});
        frontNow(function (front) {
            // Over the launcher itself: its own Control Center, with its glass
            if (!front) { ccLauncher(""); return; }
            ccHostReady(function (ready) {
                if (!ready) { ccLauncher(front); return; }
                ssap.note("Guide: Control Center drawn over " + front);
                service.call("luna://com.webos.applicationManager/launch", { id: CC_HOST, params: { apl: "cc" } }, function (m) {
                    if (m && m.payload && m.payload.returnValue === false) ccLauncher(front);
                });
            });
        });
    }
}
/* The launcher in front with its Control Center open, the app it was opened over coming back with Back: over the
   launcher, and until the TV restarts once with the app info of webos/root/cchost (it reads it at its start) */
function ccLauncher(front) {
    ssap.note("Guide: Control Center over " + (front || "the launcher"));
    service.call("luna://com.webos.applicationManager/launch", { id: APP, params: { apl_action: "controlcenter", from: front } }, function () {});
}
/* The app in front ("" for the launcher or LG's Home): the TV says, the windows drawn over the apps left out */
function frontNow(cb) {
    service.call("luna://com.webos.applicationManager/getForegroundAppInfo", {}, function (m) {
        var id = String(m && m.payload && m.payload.appId || "");
        if (id === APP || id === "com.webos.app.home") id = "";
        else if (!id || NOT_AN_APP.test(id) || id === CC_HOST) id = lastApp;     // not known, a panel: the last app seen
        cb(id);
    });
}
/* Is the Control Center's window ready over the apps? The TV has APL Launcher's app info for it (its vendor, a
   window over the apps, cc.html) only once it restarted after apl-home.sh put it in place. */
var hostAt = 0, hostIs = false;
function ccHostReady(cb) {
    if (Date.now() - hostAt < 30000) { cb(hostIs); return; }
    service.call("luna://com.webos.applicationManager/getAppInfo", { id: CC_HOST }, function (m) {
        var a = (m && m.payload && m.payload.appInfo) || {};
        hostIs = a.defaultWindowType === "overlay" && /Knikt/.test(String(a.vendor || "")) &&
                 /\/cc\.html$/.test(String(a.main || "")) && ccHostIsOurs();
        hostAt = Date.now();
        cb(hostIs);
    });
}

/* ---------- the Control Center over the apps (the Guide button) ----------
   launcher/cc.html opens the launcher's own page (?apl=cc) in the window over the app in front. Its storage is
   that app's: the launcher's settings are kept here for it (ccSave, given each time an app opens over the
   launcher), and what it changes (Do Not Disturb) goes back to the launcher (back). In RAM, and in /tmp in case
   the service restarts; the remote API's key is in it, so the file is root's alone. */
var CC_FILE = "/tmp/apl-cc-state.json", ccStore = {}, ccBack = null;
try { var ccWas = JSON.parse(fs.readFileSync(CC_FILE, "utf8")); ccStore = ccWas.store || {}; ccBack = ccWas.back || null; } catch (e) {}
service.register("ccSave", guard(function (message) {
    var p = message.payload || {};
    if (p.store && typeof p.store === "object") {
        var s = {}, size = 0;
        Object.keys(p.store).slice(0, 80).forEach(function (k) {
            var v = p.store[k];
            if (/^apl\./.test(k) && typeof v === "string" && (size += k.length + v.length) < 512 * 1024) s[k] = v;
        });
        ccStore = s;
    }
    if ("back" in p) ccBack = p.back && typeof p.back === "object" ? { dnd: !!p.back.dnd, at: Date.now() } : null;
    try { fs.writeFileSync(CC_FILE, JSON.stringify({ store: ccStore, back: ccBack }), { mode: 384 }); } catch (e) {}
    message.respond({ returnValue: true });
}));
/* over: the app the Control Center is drawn over */
service.register("ccState", guard(function (message) {
    frontNow(function (front) { message.respond({ returnValue: true, over: front, store: ccStore, back: ccBack }); });
}));
function watchApps() {
    var sub = service.subscribe("luna://com.webos.applicationManager/getAppLifeEvents", { subscribe: true });
    ssap.note("watching app launches for Guide");
    sub.on("response", function (m) {
        var p = m && m.payload || {};
        if (!fs.existsSync(ROOT_DIR + "/OFF-guide")) onLife(p);
        else idleLife(String(p.appId || ""), String(p.event || ""));
    });
    sub.on("cancel", function () { setTimeout(watchApps, 5000); });
}

/* ---------- Close Unused Apps (rooted TV), as APL Overlay does on Samsung ----------
   An app left 10 minutes in the background closes on its own; one the TV opened by itself and you never used
   (LG Channels, which LG keeps preloaded) after 1 minute. Never the app in front, the launcher and its Home
   page, live TV, the inputs, AirPlay, nor an app playing sound or video. The TV keeps its memory, and the
   launcher stays smooth. Settings › Apps › Close Unused Apps turns it off (service "idle"). */
var idleOn = true, bgSince = {}, hidden = {}, frontApp = "";
var NEVER_CLOSE = /^(com\.knikt\.apllauncher|com\.webos\.app\.(home|livetv|hdmi\d*|inputcommon|livemenu|firstuse-overlay|.*systemui.*|airplay|screensaver|tvhotkey)|airplay)$/;
/* (1.3.16) Keep APL TV Open (#88), on unless the launcher says otherwise (service "idle", keepApltv): APL TV comes
   back at once from the launcher instead of starting over */
var keepApltv = true, APLTV = "com.knikt.apltv";
var PRELOADED = { "com.webos.app.lgchannels": 1 };
function idleLife(id, ev) {
    if (!id) return;
    homeLife(id, ev);
    if (ev === "foreground") { frontApp = id; delete bgSince[id]; delete hidden[id]; if (id === APLTV) prestartSeen(); }
    else if (ev === "background") { bgSince[id] = Date.now(); if (frontApp === id) frontApp = ""; }
    else if (ev === "launch" || ev === "splash") { if (frontApp !== id && !(id in bgSince)) { hidden[id] = true; bgSince[id] = Date.now(); } }
    else if (ev === "close" || ev === "stop") { delete bgSince[id]; delete hidden[id]; }
}
// The apps that play sound or video now (the media server's pipelines): never closed
function playing(cb) {
    service.call("luna://com.webos.media/getActivePipelines", {}, function (m) {
        var out = {}, list = m && m.payload;
        (Array.isArray(list) ? list : []).forEach(function (p) {
            var id = String(p.appid || p.appId || "");
            if (id && p.type !== "vtclient") out[id] = true;
        });
        cb(out);
    });
}
function idleTick() {
    if (!idleOn || fs.existsSync(ROOT_DIR + "/OFF-idleclose")) return;
    service.call("luna://com.webos.applicationManager/running", {}, function (m) {
        var apps = (m && m.payload && m.payload.running) || [];
        playing(function (busy) {
            var now = Date.now();
            apps.forEach(function (a) {
                var id = String(a.id || "");
                if (!id || id === frontApp || NEVER_CLOSE.test(id) || (keepApltv && id === APLTV) || busy[id]) return;
                if (!(id in bgSince)) { bgSince[id] = now; if (PRELOADED[id]) hidden[id] = true; return; }   // first seen behind: counted from now
                var limit = hidden[id] ? 60000 : 10 * 60000;
                if (now - bgSince[id] < limit) return;
                service.call("luna://com.webos.applicationManager/closeByAppId", { id: id }, function () {});
                ssap.note("closed " + id + (hidden[id] ? " (opened by the TV, never used)" : " (10 min in the background)"));
                delete bgSince[id]; delete hidden[id];
            });
        });
    });
}
/* ---------- Home in APL TV (rooted TV) ----------
   LG's Home is APL Launcher's Home page (webos/root/home). Before opening the launcher it asks here which app Home was
   pressed in: APL TV, with "Home in APL TV" on (the launcher's setting), goes to its own Home page instead. homeFrom is
   the last app in front other than LG's Home page and panels; the launcher in front, or that app closed, clears it. */
var homeFrom = "", apltvHome = true;
function homeLife(id, ev) {
    if (ev === "foreground") { if (id === APP) homeFrom = ""; else if (!NOT_AN_APP.test(id)) homeFrom = id; }
    else if ((ev === "close" || ev === "stop") && id === homeFrom) homeFrom = "";
}
service.register("apltvHome", guard(function (message) {
    var p = message.payload || {};
    if (typeof p.on === "boolean") apltvHome = p.on;
    message.respond({ returnValue: true, on: apltvHome });
}));
/* At Power-On (the launcher's setting): a mark in the root folder, read by LG's Home page at the next start-up
   ("homeKey" with start: true), long before the launcher has said anything */
var START_APLTV = ROOT_DIR + "/START-apltv";
service.register("startApp", guard(function (message) {
    var p = message.payload || {};
    try {
        if (p.app === "apltv") fs.writeFileSync(START_APLTV, "");
        else if (p.app === "launcher" && fs.existsSync(START_APLTV)) fs.unlinkSync(START_APLTV);
    } catch (e) { message.respond({ returnValue: false, errorText: e.code || String(e) }); return; }
    message.respond({ returnValue: true, app: fs.existsSync(START_APLTV) ? "apltv" : "launcher" });
}));
// Asked by LG's Home page (com.webos.app.home, ours on a rooted TV): only which way Home goes, nothing else
service.register("homeKey", function (message) {
    var s = caller(message);
    if (!allowed(message) && s !== "com.webos.app.home" && s.indexOf("com.webos.app.home-") !== 0) {
        message.respond({ returnValue: false, errorText: "not allowed" });
        return;
    }
    var p = message.payload || {}, start = false;
    try { start = fs.existsSync(START_APLTV); } catch (e) {}
    // start: the Home page's first opening at a start-up, which way it goes then
    // once per start-up of the TV (/tmp goes with it): the Home page opened again later (the app manager restarted)
    // doesn't open APL TV again
    if (p.start) {
        var mark = "/tmp/apl-start-app-done";
        try { if (start && fs.existsSync(mark)) start = false; else if (start) fs.writeFileSync(mark, ""); } catch (e) { start = false; }
        message.respond({ returnValue: true, to: start ? APLTV : "", back: APP });
        return;
    }
    message.respond({ returnValue: true, to: apltvHome && homeFrom === APLTV ? APLTV : "", back: APP });
});

/* ---------- (1.3.17) Prestart APL TV at Power-On (#88), rooted TV ----------
   After a full start of the TV, a while after the launcher is up, APL TV is opened hidden, the way webOS opens its
   own apps at boot (bootd: launch parameter launchedHidden, no splash): its page loads behind the launcher, nothing on
   screen, no sound (it opens on its Home tab, so no start channel), and the first opening is warm. Keep APL TV Open
   keeps it there. Asked by the launcher ("prestart" {params}) only with its setting on, Keep APL TV Open on, At
   Power-On on the launcher and APL TV installed. Here: in the first 10 minutes after the TV started, once (/tmp), on
   a TV with 1.5 GB of memory or more and 400 MB free at that moment, never when APL TV already runs, only with the
   launcher in front (tried again every 30 s, 8 times). A TV that shows it anyway (APL TV in front within 5 s): the
   launcher comes back at once, APL TV stays open behind it, and this TV is not asked again (PRESTART-shows). */
var PRESTART_DONE = "/tmp/apl-prestart-apltv", PRESTART_SHOWS = ROOT_DIR + "/PRESTART-shows";
var PRESTART_WAIT = 30000, PRESTART_KEYS = /^(profile|profileName|profileColor|profileKid)$/, prestartAt = 0;
function memInfo() {
    var m = { total: 0, free: 0 };
    try {
        String(fs.readFileSync("/proc/meminfo", "utf8")).split("\n").forEach(function (l) {
            var r = /^(MemTotal|MemAvailable):\s+(\d+)/.exec(l);
            if (r) m[r[1] === "MemTotal" ? "total" : "free"] = parseInt(r[2], 10);
        });
    } catch (e) {}
    return m;
}
function uptimeS() {
    try { return parseFloat(String(fs.readFileSync("/proc/uptime", "utf8")).split(" ")[0]) || 0; } catch (e) { return 0; }
}
service.register("prestart", guard(function (message) {
    var p = message.payload || {}, mem = memInfo();
    function no(why) { ssap.note("prestart APL TV: " + why); message.respond({ returnValue: true, started: false, why: why }); }
    if (!ROOT) { message.respond({ returnValue: false, errorText: "not rooted", notRooted: true }); return; }
    if (fs.existsSync(PRESTART_SHOWS)) { no("not on this TV, it showed APL TV (" + PRESTART_SHOWS + ")"); return; }
    if (fs.existsSync(PRESTART_DONE)) { no("done once since the TV started"); return; }
    if (uptimeS() > 600) { no("the TV started more than 10 minutes ago"); return; }
    if (!keepApltv) { no("Keep APL TV Open is off"); return; }
    if (mem.total && mem.total < 1536 * 1024) { no("not on a TV with " + Math.round(mem.total / 1024) + " MB of memory"); return; }
    try { fs.writeFileSync(PRESTART_DONE, ""); } catch (e) { no("no mark in /tmp: " + (e.code || e)); return; }
    // what APL TV is opened with: the launcher's profile, its Home tab (no start channel, nothing played)
    var params = {}, given = p.params && typeof p.params === "object" ? p.params : {};
    Object.keys(given).forEach(function (k) {
        if (PRESTART_KEYS.test(k) && typeof given[k] === "string" && given[k].length <= 120) params[k] = given[k];
    });
    params.tab = "home";
    params.prestart = "1";
    params.launchedHidden = true;
    ssap.note("prestart APL TV in " + PRESTART_WAIT / 1000 + " s");
    message.respond({ returnValue: true, started: true, inMs: PRESTART_WAIT });
    setTimeout(function () { prestartTry(params, 0); }, PRESTART_WAIT);
}));
function prestartTry(params, tries) {
    function again(why) {
        if (tries >= 7 || uptimeS() > 900) { ssap.note("prestart APL TV: given up, " + why); return; }
        setTimeout(function () { prestartTry(params, tries + 1); }, 30000);
    }
    if (fs.existsSync(PRESTART_SHOWS)) return;
    service.call("luna://com.webos.applicationManager/running", {}, function (m) {
        var running = ((m && m.payload && m.payload.running) || []).some(function (a) { return a && a.id === APLTV; });
        // At Power-On = APL TV, or opened by you meanwhile: nothing to do
        if (running) { ssap.note("prestart APL TV: already open"); return; }
        service.call("luna://com.webos.applicationManager/getForegroundAppInfo", {}, function (f) {
            var front = String(f && f.payload && f.payload.appId || "");
            if (front !== APP) { again((front || "nothing") + " in front"); return; }
            var mem = memInfo();
            if (mem.free && mem.free < 400 * 1024) { ssap.note("prestart APL TV: only " + Math.round(mem.free / 1024) + " MB free"); return; }
            prestartAt = Date.now();
            ssap.note("prestart APL TV: opening it hidden");
            service.call("luna://com.webos.applicationManager/launch", { id: APLTV, noSplash: true, params: params }, function (r) {
                var ok = !(r && r.payload && r.payload.returnValue === false);
                if (!ok) { prestartAt = 0; ssap.note("prestart APL TV: refused, " + (r.payload.errorText || "?")); }
            });
            // the life events say so too (prestartSeen); asked as well, in case one is missed
            [1500, 4000].forEach(function (ms) {
                setTimeout(function () {
                    if (!prestartAt) return;
                    service.call("luna://com.webos.applicationManager/getForegroundAppInfo", {}, function (g) {
                        if (String(g && g.payload && g.payload.appId || "") === APLTV) prestartSeen();
                    });
                }, ms);
            });
            setTimeout(function () { if (prestartAt) { prestartAt = 0; ssap.note("prestart APL TV: open behind the launcher"); } }, 5000);
        });
    });
}
// APL TV in front within 5 s of the hidden opening: this TV shows it. The launcher back at once, never again here.
function prestartSeen() {
    if (!prestartAt || Date.now() - prestartAt > 5000) return;
    prestartAt = 0;
    try { fs.writeFileSync(PRESTART_SHOWS, ""); } catch (e) {}
    ssap.note("prestart APL TV: this TV showed it, the launcher back, not asked again");
    service.call("luna://com.webos.applicationManager/launch", { id: APP }, function () {});
}

/* (1.3.16) From Your Phone (#85, #71): the page for the phone, phone.js */
var phonePage = require("./phone.js");
service.register("phone", guard(function (message) {
    phonePage.handle(message.payload || {}, function (answer) { message.respond(answer); });
}));

service.register("idle", guard(function (message) {
    var p = message.payload || {};
    if (typeof p.on === "boolean") idleOn = p.on;
    if (typeof p.keepApltv === "boolean") keepApltv = p.keepApltv;
    message.respond({ returnValue: true, on: idleOn, root: ROOT });
}));
if (ROOT) {
    stayAwake();
    watchApps();
    service.call("luna://com.webos.applicationManager/getForegroundAppInfo", {}, function (m) { frontApp = String(m && m.payload && m.payload.appId || frontApp); });
    setInterval(idleTick, 30000);
}

/* ---------- APL TV's Top Shelf ----------
   APL TV writes what you were watching in /tmp/apltv-shelf.json (its own service, POST /shelf): titles,
   pictures, progress, no address and no account. A page cannot read a file: this hands that one file
   over, cut down to what the launcher shows. No root needed (services share /tmp). */
var SHELF_FILE = "/tmp/apltv-shelf.json";
service.register("shelf", guard(function (message) {
    fs.stat(SHELF_FILE, function (err, st) {
        if (err || !st.isFile() || st.size > 400000) { message.respond({ returnValue: false, errorText: "no shelf" }); return; }
        fs.readFile(SHELF_FILE, "utf8", function (e, txt) {
            var s = null;
            try { s = JSON.parse(txt); } catch (x) {}
            if (e || !s || typeof s !== "object") { message.respond({ returnValue: false, errorText: "no shelf" }); return; }
            message.respond({ returnValue: true, shelf: {
                app: s.app, at: s.at,
                continueWatching: Array.isArray(s.continueWatching) ? s.continueWatching.slice(0, 4) : [],
                lastChannel: s.lastChannel || null
            } });
        });
    });
}));

service.register("memory", guard(function (message) {
    fs.readFile("/proc/meminfo", "utf8", function (err, txt) {
        if (err) { message.respond({ returnValue: false, errorText: err.code || "meminfo" }); return; }
        var kb = 0;
        String(txt).split("\n").forEach(function (l) {
            var m = /^(MemAvailable|SwapFree):\s+(\d+)/.exec(l);
            if (m) kb += parseInt(m[2], 10);
        });
        message.respond({ returnValue: true, kb: kb });
    });
}));

/* ---------- Developer Mode: never let it run out ----------
   When LG's Developer Mode session runs out (1000 hours), the TV deletes every app installed through it,
   this launcher, APL TV and the Homebrew Channel included, and it must be set up again. The Developer
   Mode app's Extend button asks LG's server to start the 1000 hours again, with the session token the
   TV keeps; the launcher does the same once a day, as soon as fewer than 960 hours are left. */
var DEV_TOKEN = "/var/luna/preferences/devmode_enabled";
function lge(what, token) {
    return new Promise(function (resolve, reject) {
        https.get("https://developer.lge.com/secure/" + what + ".dev?sessionToken=" + encodeURIComponent(token), { timeout: 15000 }, function (r) {
            var body = "";
            r.on("data", function (d) { body += d; });
            r.on("end", function () { try { resolve(JSON.parse(body)); } catch (e) { reject(new Error("LG: " + body.slice(0, 80))); } });
        }).on("error", reject).on("timeout", function () { this.destroy(new Error("LG didn't answer")); });
    });
}
function hoursLeft(r) {
    var m = /^(\d+):(\d+)/.exec(String(r && r.errorMsg || ""));
    return r && r.result === "success" && m ? parseInt(m[1], 10) + parseInt(m[2], 10) / 60 : null;
}
service.register("devmode", guard(function (message) {
    var token = "";
    try { token = fs.readFileSync(DEV_TOKEN, "utf8").trim(); } catch (e) {}
    if (!/^[0-9a-f]{20,128}$/i.test(token)) { message.respond({ returnValue: false, errorText: "no Developer Mode session on this TV" }); return; }
    var extend = !!(message.payload || {}).extend, extended = false;
    lge("CheckDevModeSession", token).then(function (r) {
        var h = hoursLeft(r);
        if (h === null) throw new Error("LG: " + (r && r.errorMsg || "?"));
        if (!extend || h >= 960) return h;
        return lge("ResetDevModeSession", token).then(function () { return lge("CheckDevModeSession", token); }).then(function (r2) {
            var h2 = hoursLeft(r2);
            extended = h2 !== null && h2 > h;
            ssap.note("Developer Mode: " + Math.floor(h) + " h left, " + (extended ? "renewed: " + Math.floor(h2) + " h" : "renewal refused"));
            return h2 === null ? h : h2;
        });
    }).then(function (h) {
        message.respond({ returnValue: true, hours: Math.floor(h), extended: extended });
    }, function (e) {
        message.respond({ returnValue: false, errorText: e.message });
    });
}));

/* ---------- the page's resolution (rooted TV) ----------
   LG reads an app's resolution (appinfo.json) when it is installed, never again. The launcher comes in 1920 x 1080
   (smooth: in 4K a G5 spends about 10 ms of each frame handing the picture to the screen); 3840 x 2160 is sharper.
   {} reads it; {set: "1920x1080"|"3840x2160"} rebuilds this very package from the installed files (keys, fonts and
   avatars included), the resolution changed, and installs it with LG's own installer, as an update would: the
   launcher closes, then opens again by itself about half a minute later. No PC, no download. Log: /tmp/apl-res.log */
var RES_OK = { "1920x1080": 1, "3840x2160": 1 };
var REBUILD = [
    "#!/bin/sh",
    "A='@APP@'; S='@SVC@'; RES='@RES@'; W=/tmp/apl-res",
    "exec > /tmp/apl-res.log 2>&1",
    "echo \"rebuilding in $RES\"",
    "rm -rf \"$W\" && mkdir -p \"$W/data/usr/palm/applications\" \"$W/data/usr/palm/services\" \"$W/data/usr/palm/packages/" + APP + "\" \"$W/ctl\" || exit 1",
    "cp -a \"$A\" \"$W/data/usr/palm/applications/" + APP + "\" && cp -a \"$S\" \"$W/data/usr/palm/services/" + ID + "\" || exit 1",
    "J=\"$W/data/usr/palm/applications/" + APP + "/appinfo.json\"",
    "sed -i 's/\"resolution\": *\"[0-9x]*\"/\"resolution\": \"'\"$RES\"'\"/' \"$J\"",
    "grep -q \"\\\"resolution\\\": \\\"$RES\\\"\" \"$J\" || { echo 'appinfo.json not changed'; exit 1; }",
    "VER=$(sed -n 's/.*\"version\": *\"\\([^\"]*\\)\".*/\\1/p' \"$J\" | head -1)",
    "printf '{\"id\":\"" + APP + "\",\"version\":\"%s\",\"app\":\"" + APP + "\",\"services\":[\"" + ID + "\"]}\n' \"$VER\" > \"$W/data/usr/palm/packages/" + APP + "/packageinfo.json\"",
    "SIZE=$(( $(du -sk \"$W/data\" | cut -f1) * 1024 ))",
    "printf 'Package: " + APP + "\nVersion: %s\nSection: misc\nPriority: optional\nArchitecture: all\nInstalled-Size: %s\nMaintainer: N/A <nobody@example.com>\nDescription: This is a webOS application.\nwebOS-Package-Format-Version: 2\nwebOS-Packager-Version: x.y.x\n' \"$VER\" \"$SIZE\" > \"$W/ctl/control\"",
    "cd \"$W/ctl\" && tar -czf ../control.tar.gz control || exit 1",
    "cd \"$W/data\" && tar -czf ../data.tar.gz usr || exit 1",
    "cd \"$W\" && printf '2.0\n' > debian-binary && T=$(date +%s)",
    // busybox ar only reads archives: the ar container (an .ipk) is written here, as ares-package writes it
    "{ printf '!<arch>\n'; for f in debian-binary control.tar.gz data.tar.gz; do n=$(wc -c < \"$f\"); n=$((n + 0)); printf '%-16s%-12s%-6s%-6s%-8s%-10s`\n' \"$f\" \"$T\" 0 0 100644 \"$n\"; cat \"$f\"; [ $((n % 2)) -eq 1 ] && printf '\n'; done; } > \"$W/apl.ipk\"",
    "rm -rf \"$W/data\" \"$W/ctl\"",
    "echo \"package $(wc -c < \"$W/apl.ipk\") bytes, installing\"",
    "luna-send -i luna://com.webos.appInstallService/dev/install '{\"id\":\"com.ares.defaultName\",\"ipkUrl\":\"'\"$W/apl.ipk\"'\",\"subscribe\":true}' > \"$W/install.log\" 2>&1 &",
    "P=$!; i=0; ok=0",
    "while [ $i -lt 180 ]; do sleep 1; i=$((i + 1)); if grep -q '\"installed\"' \"$W/install.log\"; then ok=1; break; fi; if grep -qiE 'install failed|\"returnValue\": *false|errorText' \"$W/install.log\"; then break; fi; done",
    "kill $P 2>/dev/null; cat \"$W/install.log\"; rm -rf \"$W\"",          // /tmp is memory: nothing left there
    "[ $ok = 1 ] || { echo 'install failed'; exit 1; }",
    "echo \"installed in $i s\"; sleep 2",
    "luna-send -n 1 luna://com.webos.applicationManager/launch '{\"id\":\"" + APP + "\"}'"
].join("\n") + "\n";
function appFolder(cb) {
    service.call("luna://com.webos.applicationManager/getAppInfo", { id: APP }, function (m) {
        var a = m && m.payload && m.payload.appInfo;
        cb(a && a.folderPath ? String(a.folderPath) : "", a && a.resolution ? String(a.resolution) : "");
    });
}
service.register("resolution", guard(function (message) {
    var want = String((message.payload || {}).set || "");
    appFolder(function (dir, now) {
        if (!want) { message.respond({ returnValue: true, resolution: now, root: ROOT }); return; }
        if (!ROOT) { message.respond({ returnValue: false, errorText: "not rooted", notRooted: true }); return; }
        if (!RES_OK[want]) { message.respond({ returnValue: false, errorText: "unknown resolution" }); return; }
        if (want === now) { message.respond({ returnValue: true, resolution: now, unchanged: true }); return; }
        var svcDir = dir.replace(/\/applications\/[^\/]+\/?$/, "/services/" + ID);
        if (!/^\/media\/developer\/apps\/usr\/palm\/applications\//.test(dir) || !fs.existsSync(svcDir)) {
            message.respond({ returnValue: false, errorText: "not installed in Developer Mode's folder" });
            return;
        }
        try {
            fs.writeFileSync("/tmp/apl-res.sh", REBUILD.replace(/@APP@/g, dir).replace(/@SVC@/g, svcDir).replace(/@RES@/g, want), { mode: 493 });
        } catch (e) { message.respond({ returnValue: false, errorText: e.code || String(e) }); return; }
        ssap.note("rebuilding the launcher in " + want);
        message.respond({ returnValue: true, resolution: want, rebuilding: true });
        // Its own session: the install stops this service, and the script must live on to open the launcher again
        setTimeout(function () {
            require("child_process").spawn("sh", ["-c", "setsid sh /tmp/apl-res.sh </dev/null >/dev/null 2>&1 &"],
                                           { detached: true, stdio: "ignore" }).unref();
        }, 400);
    });
}));

/* ---------- the apps' icons and backgrounds ----------
   The TV gives its apps' icons on https://127.0.0.1:3001 (its own certificate, which the launcher's page
   refuses) and their backgrounds as files of the apps (which the page can't read). Both are served here,
   on this TV only (127.0.0.1), with the header that lets the launcher read their colours (its Top Shelf
   artwork is made from them, as on Samsung):
     http://127.0.0.1:8767/icon?u=<https://127.0.0.1:3001/resources/…>
     http://127.0.0.1:8767/file?p=</media/cryptofs/apps/usr/palm/applications/<app>/…png> */
var ART_PORT = 8767;
var ICON_RE = /^https?:\/\/127\.0\.0\.1:300[01]\/resources\/[A-Za-z0-9]+\/[^?#]+$/;
var FILE_RE = /^\/(media\/cryptofs\/apps\/usr|usr|mnt\/otncabi\/usr|media\/developer\/apps\/usr)\/palm\/applications\/[A-Za-z0-9._-]+\/[^?#]+\.(png|jpe?g|webp)$/i;
var TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
var cache = {}, cacheOrder = [], CACHE_MAX = 120;
function remember(k, v) {
    if (!cache[k]) { cacheOrder.push(k); if (cacheOrder.length > CACHE_MAX) delete cache[cacheOrder.shift()]; }
    cache[k] = v;
}
function sendImage(res, img) {
    res.writeHead(200, { "Content-Type": img.type, "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=86400" });
    res.end(img.body);
}
function proxyIcon(src, k, res) {
    src = src.replace(/^http:\/\/127\.0\.0\.1:3000\//, "https://127.0.0.1:3001/");
    https.get(src, { rejectUnauthorized: false, timeout: 8000 }, function (r) {
        var parts = [];
        r.on("data", function (d) { parts.push(d); });
        r.on("end", function () {
            if (r.statusCode !== 200) { res.writeHead(r.statusCode || 502); res.end(); return; }
            var img = { type: r.headers["content-type"] || "image/png", body: Buffer.concat(parts) };
            remember(k, img);
            sendImage(res, img);
        });
    }).on("error", function () { res.writeHead(502); res.end(); });
}
var artServer = null;
/* Apple's Aerial videos for the screen saver and the Aerial wallpaper (aerial.js): /aerial/<Apple's path> */
var aerial = require("./aerial.js");
function startArt() {
    if (artServer) return;
    artServer = http.createServer(function (req, res) {
        if (/^\/aerial\//.test(req.url)) { aerial.relay(req, res, req.url.split("?")[0]); return; }
        var u;
        try { u = new URL(req.url, "http://127.0.0.1"); } catch (e) { res.writeHead(400); res.end(); return; }
        var k = u.pathname + "?" + u.search;
        if (cache[k]) { sendImage(res, cache[k]); return; }
        if (u.pathname === "/icon") {
            var src = String(u.searchParams.get("u") || ""), xl = String(u.searchParams.get("xl") || "");
            var srcOk = ICON_RE.test(src) && src.indexOf("..") === -1, xlOk = FILE_RE.test(xl) && xl.indexOf("..") === -1;
            if (!srcOk && !xlOk) { res.writeHead(403); res.end(); return; }
            // The app's own 192 px icon first (sharper on the Home Screen), then the one the TV serves
            if (xlOk) {
                fs.readFile(xl, function (err, body) {
                    if (!err && body.length) {
                        var img = { type: TYPES[xl.split(".").pop().toLowerCase()] || "image/png", body: body };
                        remember(k, img);
                        sendImage(res, img);
                    } else if (srcOk) proxyIcon(src, k, res);
                    else { res.writeHead(404); res.end(); }
                });
                return;
            }
            proxyIcon(src, k, res);
            return;
        }
        if (u.pathname === "/file") {
            var p = String(u.searchParams.get("p") || "");
            if (!FILE_RE.test(p) || p.indexOf("..") !== -1) { res.writeHead(403); res.end(); return; }
            fs.readFile(p, function (err, body) {
                if (err) { res.writeHead(404); res.end(); return; }
                var img = { type: TYPES[p.split(".").pop().toLowerCase()] || "image/png", body: body };
                if (body.length < 3000000) remember(k, img);
                sendImage(res, img);
            });
            return;
        }
        res.writeHead(404); res.end();
    });
    artServer.on("error", function (e) { ssap.note("art server: " + (e.code || e.message)); artServer = null; });
    artServer.listen(ART_PORT, "127.0.0.1");
}
startArt();
