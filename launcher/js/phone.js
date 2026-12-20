/* ============================================================
   js/phone.js - From Your Phone (1.3.16, #85, #71).

   A page on the phone, for what is long to type with a remote: Home Assistant's
   address and token, the API keys (TMDB, YouTube, Fanart.tv), and a copy of the
   launcher's settings (app order, hidden apps, profiles, appearance) to keep on
   the phone and to send back after a reset.

   The launcher's own service on the screen opens a small web server while this
   panel is open, 15 minutes at most: Samsung's bridge (bridge/service.js, or the
   .NET bridge of the full package), LG's service (webos/service/phone.js), the
   Android app (PhoneServer.kt). It serves this page at http://<screen>:8773/<code>,
   with a random code that changes every time, and keeps what the phone sends to
   /<code>/send until the launcher reads it. Nothing goes through the Internet.

   ES5: the screens' browsers are old.
   ============================================================ */
(function (global) {
    "use strict";

    var APL = global.APL, sys = APL.sys;
    var MINUTES = 15, POLL_MS = 1500, PART = 3000;
    var KEY_NAMES = ["tmdb", "youtube", "fanart"];
    var TYPED = "apl.keysTyped";                 // the keys sent from the phone, on Samsung and LG (not in the settings copy)

    /* ---------- the keys sent from the phone: used before the package's own (liveshelf.js reads them at start) ---------- */
    function typedKeys() {
        try { var k = JSON.parse(global.localStorage.getItem(TYPED) || "{}"); return k && typeof k === "object" ? k : {}; } catch (e) { return {}; }
    }

    /* ---------- the service that serves the page, on each platform ---------- */
    function transport() {
        var B = global.APLAndroid, P = APL.platform;
        if (B && B.phoneStart) {
            return {
                start: function (code) { return Promise.resolve(JSON.parse(B.phoneStart(code, MINUTES) || "{}")); },
                page: function (html) { return Promise.resolve(B.phonePage(html)); },
                poll: function () { return Promise.resolve(JSON.parse(B.phonePoll() || "{}")); },
                stop: function () { try { B.phoneStop(); } catch (e) {} }
            };
        }
        if (P && P.service && P.name !== "android") {          // LG (webos.js)
            return {
                start: function (code) { return P.service("phone", { action: "start", code: code, minutes: MINUTES }); },
                page: function (html) { return pieces(html, function (part, parts, text) { return P.service("phone", { action: "page", part: part, parts: parts, text: text }); }); },
                poll: function () { return P.service("phone", { action: "poll" }); },
                stop: function () { P.service("phone", { action: "stop" }).catch(function () {}); }
            };
        }
        if (sys.bridge && !sys.PREVIEW) {                       // Samsung: the launcher's bridge
            var ask = function (method, path, body) {
                return sys.bridge(method, path, body || "", 20000).then(function (r) {
                    if (r.status >= 400) throw new Error("phone " + r.status);
                    return JSON.parse(r.body || "{}");
                });
            };
            return {
                start: function (code) { return ask("POST", "/phone-start", JSON.stringify({ code: code, minutes: MINUTES })); },
                page: function (html) { return pieces(html, function (part, parts, text) { return ask("POST", "/phone-page?part=" + part + "&parts=" + parts, text); }); },
                poll: function () { return ask("GET", "/phone-poll"); },
                stop: function () { ask("POST", "/phone-stop").catch(function () {}); }
            };
        }
        return null;
    }
    /* A message to the service is small on Samsung (a message port): the page goes in pieces, one after the other */
    function pieces(text, send) {
        var parts = Math.max(1, Math.ceil(text.length / PART)), i = 0;
        return (function next() {
            if (i >= parts) return Promise.resolve();
            var at = i++;
            return send(at, parts, text.substr(at * PART, PART)).then(next);
        })();
    }

    function code() {
        var chars = "abcdefghijkmnpqrstuvwxyz23456789", out = "", bytes = [];
        try { bytes = global.crypto.getRandomValues(new Uint8Array(12)); } catch (e) {}
        for (var i = 0; i < 12; i++) out += chars.charAt((bytes[i] !== undefined ? bytes[i] : Math.floor(Math.random() * 256)) % chars.length);
        return out;
    }

    /* ---------- the page itself ---------- */
    function esc(s) {
        return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }
    function screenName() {
        try { var p = sys.product(); return (p && (p.name || p.model)) || ""; } catch (e) { return ""; }
    }
    function haAddress() {
        var ha = global.CleanFrameHA;
        return (ha && ha.dashboardUrl && ha.dashboardUrl()) || "";
    }
    function pageHtml() {
        var t = APL.t;
        var data = {
            app: "APL Launcher", kind: "settings", version: 1, made: new Date().toISOString(),
            from: screenName(), launcher: sys.version, settings: sys.settingsCopy ? sys.settingsCopy() : {}
        };
        var texts = {
            sent: t("Sent. Look at the screen."), failed: t("The screen did not answer. Is the panel still open on the screen?"),
            pick: t("Choose a copy saved from APL Launcher first."), bad: t("This file is not a copy of APL Launcher's settings."),
            empty: t("Type something first.")
        };
        var json = JSON.stringify({ data: data, texts: texts }).replace(/</g, "\\u003c");
        function field(id, label, type, value, hint) {
            return '<label for="' + id + '">' + esc(label) + '</label><input id="' + id + '" type="' + type + '" autocomplete="off" autocapitalize="off" spellcheck="false" value="' +
                   esc(value || "") + '"' + (hint ? ' placeholder="' + esc(hint) + '"' : "") + ">";
        }
        return '<!DOCTYPE html><html lang="' + esc(APL.lang || "en") + '"><head><meta charset="utf-8">' +
            '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">' +
            "<title>APL Launcher</title><style>" +
            "body{margin:0;padding:24px 18px 48px;background:#000;color:#f5f5f7;font:17px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}" +
            "h1{font-size:28px;margin:0 0 4px}h2{font-size:20px;margin:0 0 6px}.sub{color:#98989d;margin:0 0 22px}" +
            "section{background:#1c1c1e;border-radius:18px;padding:18px;margin:0 0 18px}p{margin:0 0 12px;color:#c7c7cc}" +
            "label{display:block;font-size:14px;color:#98989d;margin:10px 0 4px}" +
            "input{box-sizing:border-box;width:100%;font:inherit;color:#fff;background:#2c2c2e;border:0;border-radius:12px;padding:12px}" +
            "button{font:inherit;font-weight:600;color:#000;background:#fff;border:0;border-radius:14px;padding:12px 18px;margin:14px 8px 0 0}" +
            "button.alt{background:#3a3a3c;color:#fff}.st{min-height:1.4em;margin-top:10px;color:#30d158}.st.bad{color:#ff453a}" +
            "</style></head><body>" +
            "<h1>APL Launcher</h1><p class=\"sub\">" + esc(screenName()) + "</p>" +
            '<section><h2>Home Assistant</h2><p>' + esc(t("The address of your Home Assistant and a long-lived access token (in Home Assistant: your profile, Security, Long-lived access tokens).")) + "</p>" +
            field("haUrl", t("Address"), "url", haAddress(), "http://homeassistant.local:8123") +
            field("haToken", t("Token"), "password", "", "") +
            '<button id="haSend">' + esc(t("Send to the Screen")) + '</button><div class="st" id="haSt"></div></section>' +
            "<section><h2>" + esc(t("Online Services")) + "</h2><p>" + esc(t("Keys for films, series and videos in the Top Shelf. Leave a box empty to keep the key the screen has.")) + "</p>" +
            field("tmdb", t("TMDB Key"), "text", "", "") + field("youtube", t("YouTube Key"), "text", "", "") + field("fanart", t("Fanart.tv Key"), "text", "", "") +
            '<button id="keysSend">' + esc(t("Send to the Screen")) + '</button><div class="st" id="keysSt"></div></section>' +
            "<section><h2>" + esc(t("Back Up Your Settings")) + "</h2><p>" + esc(t("Keep a copy of the app order, hidden apps, folders, profiles and appearance on your phone. After a reset, send it back from here.")) + "</p>" +
            '<button id="save">' + esc(t("Save a Copy")) + '</button><button class="alt" id="pick">' + esc(t("Send a Copy Back")) + "</button>" +
            '<input id="file" type="file" accept=".json,application/json" style="display:none"><div class="st" id="copySt"></div></section>' +
            "<script>var X=" + json + ";" + PHONE_SCRIPT + "</script></body></html>";
    }
    /* Runs on the phone */
    var PHONE_SCRIPT = [
        "function $(i){return document.getElementById(i);}",
        "function say(id,text,bad){var e=$(id);e.textContent=text;e.className='st'+(bad?' bad':'');}",
        "function send(o,id){var x=new XMLHttpRequest();x.open('POST',location.pathname.replace(/\\/$/,'')+'/send');x.setRequestHeader('Content-Type','application/json');",
        "x.onload=function(){say(id,x.status==200?X.texts.sent:X.texts.failed,x.status!=200);};x.onerror=function(){say(id,X.texts.failed,true);};x.send(JSON.stringify(o));}",
        "$('haSend').onclick=function(){var u=$('haUrl').value.trim(),k=$('haToken').value.trim();if(!u||!k){say('haSt',X.texts.empty,true);return;}send({type:'ha',url:u,token:k},'haSt');};",
        "$('keysSend').onclick=function(){var o={type:'keys'},n=0;['tmdb','youtube','fanart'].forEach(function(k){var v=$(k).value.replace(/\\s+/g,'');if(v){o[k]=v;n++;}});if(!n){say('keysSt',X.texts.empty,true);return;}send(o,'keysSt');};",
        "$('save').onclick=function(){var b=new Blob([JSON.stringify(X.data,null,1)],{type:'application/json'}),a=document.createElement('a');",
        "a.href=URL.createObjectURL(b);a.download='apl-launcher-settings-'+X.data.made.slice(0,10)+'.json';document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},2000);};",
        "$('pick').onclick=function(){$('file').click();};",
        "$('file').onchange=function(){var f=this.files&&this.files[0];if(!f){say('copySt',X.texts.pick,true);return;}var r=new FileReader();",
        "r.onload=function(){var d;try{d=JSON.parse(r.result);}catch(e){}if(!d||d.app!=='APL Launcher'||d.kind!=='settings'||typeof d.settings!=='object'){say('copySt',X.texts.bad,true);return;}",
        "send({type:'restore',copy:d},'copySt');};r.readAsText(f);this.value='';};"
    ].join("");

    /* ---------- the panel on the screen ---------- */
    var session = null;

    function open() {
        var tr = transport();
        if (!tr) { APL.toast(APL.t("Not available on this screen")); return; }
        close();
        var s = { tr: tr, code: code(), timer: 0, closed: false, status: null, until: Date.now() + MINUTES * 60000 };
        session = s;
        var box = document.createElement("div"), qr = document.createElement("div"), url = document.createElement("div"), status = document.createElement("div");
        box.className = "aplalert__qr phone";
        url.className = "aplalert__qrurl";
        status.className = "phone__status";
        status.textContent = APL.t("Starting…");
        box.appendChild(qr); box.appendChild(url); box.appendChild(status);
        s.status = status;
        APL.alert({ title: APL.t("From Your Phone"),
                    message: APL.t("Scan the code with your phone's camera, on the same network as the screen: Home Assistant, the keys and a copy of your settings, typed on the phone."),
                    node: box, buttons: [{ label: APL.t("Close") }],
                    onClose: function () { stop(s); } });
        tr.start(s.code).then(function (r) {
            if (s.closed) return;
            // A home network's address first (a VPN's or a virtual one comes before it at times)
            var ips = (r && r.ips) || [], ip = ips.filter(function (a) { return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a); })[0] || ips[0];
            if (!r || !r.port || !ip) throw new Error("no port");
            var link = "http://" + ip + ":" + r.port + "/" + s.code;
            return tr.page(pageHtml()).then(function () {
                if (s.closed) return;
                if (APL.qr) qr.appendChild(APL.qr.canvas(link, 360));
                url.textContent = link.replace(/^http:\/\//, "");
                status.textContent = APL.t("Waiting for your phone…");
                poll(s);
            });
        }).catch(function (e) {
            if (s.closed) return;
            status.textContent = APL.t("The page for the phone could not open: {error}", { error: (e && e.message) || "?" });
        });
    }

    function poll(s) {
        if (s.closed) return;
        if (Date.now() > s.until) { stop(s); if (APL.alert.isOpen()) APL.alert.close(); return; }
        s.timer = setTimeout(function () {
            s.tr.poll().then(function (r) {
                if (s.closed) return;
                ((r && r.msgs) || []).forEach(function (m) {
                    var o = null;
                    try { o = typeof m === "string" ? JSON.parse(m) : m; } catch (e) {}
                    if (o) handle(s, o);
                });
                poll(s);
            }, function () { poll(s); });
        }, POLL_MS);
    }

    function stop(s) {
        if (!s || s.closed) return;
        s.closed = true;
        clearTimeout(s.timer);
        s.tr.stop();
        if (session === s) session = null;
    }
    function close() { if (session) { var s = session; stop(s); if (APL.alert.isOpen && APL.alert.isOpen()) APL.alert.close(); } }

    function say(s, text) { if (s && s.status) s.status.textContent = text; }

    function handle(s, o) {
        if (o.type === "ha") {
            var ha = global.CleanFrameHA;
            if (!ha || !ha.setToken) { say(s, APL.t("Not available on this screen")); return; }
            say(s, APL.t("Checking with Home Assistant…"));
            ha.setToken(String(o.url || ""), String(o.token || ""), function (err) {
                say(s, err ? err : APL.t("Home Assistant is connected. The Home app shows your home."));
                if (err) return;
                APL.toast(APL.t("Home Assistant is connected."), true);
                if (APL.refreshHome) APL.refreshHome();          // the Home tile comes with the token, as after the connect screen (home-app.js)
            });
            return;
        }
        if (o.type === "keys") {
            var got = {}, n = 0;
            KEY_NAMES.forEach(function (k) {
                var v = String(o[k] || "").replace(/\s+/g, "");
                if (/^[A-Za-z0-9_-]{8,100}$/.test(v)) { got[k] = v; n++; }
            });
            if (!n) { say(s, APL.t("This doesn't look like a key.")); return; }
            saveKeys(got);
            say(s, APL.t("Saved: the Top Shelf uses it now."));
            return;
        }
        if (o.type === "restore" && o.copy && typeof o.copy.settings === "object") {
            var copy = o.copy;
            APL.alert.close();                // the panel and its page close (onClose), then the question
            APL.alert({ title: APL.t("Put This Copy Back?"),
                        message: APL.t("The settings of this screen are replaced by the ones of the copy from {date} ({screen}). The launcher then starts again.",
                                       { date: String(copy.made || "").slice(0, 10), screen: String(copy.from || "?").slice(0, 60) }),
                        buttons: [{ label: APL.t("Put It Back"), run: function () {
                                      var n = sys.restoreSettings(copy.settings);
                                      APL.toast(APL.t("{n} settings put back.", { n: n }), true);
                                      setTimeout(function () { global.location.reload(); }, 1500);
                                  } },
                                  { label: APL.t("Cancel") }] });
        }
    }

    /* Android keeps them in the app (Bridge.setKey); Samsung and LG on the screen, used before the package's own */
    function saveKeys(got) {
        var B = global.APLAndroid, K = global.APL_KEYS = global.APL_KEYS || {};
        if (B && B.setKey) {
            Object.keys(got).forEach(function (k) { B.setKey(k, got[k]); });
            if (APL.platform && APL.platform.applyKeys) APL.platform.applyKeys();
        } else {
            var typed = typedKeys();
            Object.keys(got).forEach(function (k) { typed[k] = got[k]; });
            sys.save(TYPED, typed);           // with the IndexedDB copy, so a screen cut at the wall keeps them
        }
        Object.keys(got).forEach(function (k) { K[k] = got[k]; });
        // The Top Shelf kept what it found without them (6 h): asked again with the new keys, as android.js does
        try {
            var del = [];
            for (var i = 0; i < global.localStorage.length; i++) {
                var name = global.localStorage.key(i);
                if (name && name.indexOf("apl.live.") === 0) del.push(name);
            }
            del.forEach(function (name) { global.localStorage.removeItem(name); });
        } catch (e) {}
    }

    APL.phone = { open: open, close: close, typedKeys: typedKeys };
})(window);
