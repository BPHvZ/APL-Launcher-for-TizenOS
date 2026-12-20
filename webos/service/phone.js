/* ============================================================
   phone.js: From Your Phone (1.3.16, #85, #71), on LG.

   A page for the phone, open only while the launcher shows its code (Settings › General & Privacy › From Your
   Phone), 15 minutes at most: Home Assistant's address and token, the API keys, a copy of the settings to keep or
   to send back. The launcher gives the page (js/phone.js, in pieces) and a random code; the phone opens
   http://<TV>:8773/<code> and posts what was typed to /<code>/send, which the launcher reads with "poll".
   Nothing else is served, and nothing without the code. The same as launcher/bridge/service.js (Samsung's web
   bridge, one file), overlay/bridge/Program.cs (Samsung's .NET bridge) and PhoneServer.kt (Android).
   ============================================================ */
"use strict";

var http = require("http");
var os = require("os");

var PORT = 8773, MAX = 1048576, INBOX = 20;
var s = fresh();
function fresh() { return { server: null, port: 0, code: "", page: "", parts: [], inbox: [], timer: null }; }

function lanAddresses() {
    var out = [];
    try {
        var nets = os.networkInterfaces();
        Object.keys(nets).forEach(function (n) {
            (nets[n] || []).forEach(function (a) { if (a.family === "IPv4" && !a.internal) out.push(a.address); });
        });
    } catch (e) {}
    return out;
}

function stop() {
    clearTimeout(s.timer);
    if (s.server) { try { s.server.close(); } catch (e) {} }
    s = fresh();
}

function serve(req, res) {
    var m = /^\/([a-z0-9]{8,32})(\/send)?\/?$/.exec(String(req.url || "").split("?")[0]);
    function end(status, type, body) {
        res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                                "Referrer-Policy": "no-referrer", "Connection": "close" });
        res.end(body);
    }
    if (!m || !s.code || m[1] !== s.code) { end(404, "text/plain", "Not found"); return; }
    if (!m[2]) {
        if (req.method !== "GET") { end(405, "text/plain", "Not allowed"); return; }
        end(200, "text/html; charset=utf-8", s.page || "<!DOCTYPE html><meta http-equiv=\"refresh\" content=\"2\">");
        return;
    }
    if (req.method !== "POST") { end(405, "text/plain", "Not allowed"); return; }
    var chunks = [], size = 0, over = false, inbox = s.inbox;
    req.on("data", function (c) {
        if (over) return;
        size += c.length;
        if (size > MAX) { over = true; end(413, "application/json", '{"ok":false}'); req.destroy(); } else chunks.push(c);
    });
    req.on("end", function () {
        if (over) return;
        var text = Buffer.concat(chunks).toString("utf8");
        try { JSON.parse(text); } catch (e) { end(400, "application/json", '{"ok":false}'); return; }
        if (inbox !== s.inbox || inbox.length >= INBOX) { end(429, "application/json", '{"ok":false}'); return; }
        inbox.push(text);
        end(200, "application/json", '{"ok":true}');
    });
}

function start(code, minutes, done) {
    stop();
    if (!/^[a-z0-9]{8,32}$/.test(String(code || ""))) { done("bad code"); return; }
    s.code = String(code);
    s.timer = setTimeout(stop, Math.min(30, Math.max(1, parseInt(minutes, 10) || 15)) * 60000);
    var server = http.createServer(serve), mine = s;
    (function listen(port) {
        server.once("error", function (e) {
            if (port) { listen(0); return; }               // 8773 taken: any free port
            if (s === mine) stop();
            done((e && (e.code || e.message)) || "error");
        });
        server.listen(port, "0.0.0.0", function () {
            if (s !== mine) { try { server.close(); } catch (e) {} return; }
            s.server = server;
            s.port = server.address().port;
            done(null);
        });
    })(PORT);
}

/* The launcher's side, the "phone" method: { action: "start", code, minutes } | { action: "page", part, parts, text }
   | { action: "poll" } | { action: "stop" } */
function handle(p, respond) {
    var action = String(p.action || "");
    if (action === "start") {
        start(p.code, p.minutes, function (err) {
            if (err) respond({ returnValue: false, errorText: "phone page: " + err });
            else respond({ returnValue: true, port: s.port, ips: lanAddresses() });
        });
    } else if (action === "page") {
        var part = parseInt(p.part, 10), parts = parseInt(p.parts, 10);
        if (!s.server || !(parts > 0) || !(part >= 0) || part >= parts || parts > 2000) { respond({ returnValue: false, errorText: "no page open" }); return; }
        s.parts[part] = String(p.text || "");
        var all = true;
        for (var i = 0; i < parts; i++) if (s.parts[i] === undefined) all = false;
        if (all) s.page = s.parts.slice(0, parts).join("");
        respond({ returnValue: true, ready: all });
    } else if (action === "poll") {
        var msgs = s.inbox;
        s.inbox = [];
        respond({ returnValue: true, open: !!s.server, msgs: msgs });
    } else {
        stop();
        respond({ returnValue: true });
    }
}

module.exports = { handle: handle, stop: stop };
