"use strict";

var assert = require("assert");
var fs = require("fs");
var path = require("path");
var vm = require("vm");
var root = path.join(__dirname, "..", "launcher", "js");
var list = [
    { id: "org.tizen.apple.apple-music", packageId: "org.tizen.apple.apple-music", name: "Apple Music", show: true, iconPath: "/opt/usr/apps/org.tizen.apple.apple-music/shared/res/icon.png" },
    { id: "org.tizen.apple.apple-music-dummy", packageId: "org.tizen.apple.apple-music", name: "Apple Music", show: true, iconPath: "/opt/usr/apps/org.tizen.apple.apple-music/shared/res/icon.png" },
    { id: "org.tizen.unrelated", name: "Internal service", show: true },
    { id: "ABCDEFGHIJ.Player", name: "Example", show: true }
];
var storage = {};
var window = {
    tizen: { application: { getAppsInfo: function () {} } },
    localStorage: {
        getItem: function (key) { return storage[key] || null; },
        setItem: function (key, value) { storage[key] = value; }
    },
    APL: { t: function (text) { return text; }, sys: { appsInfo: function () { return Promise.resolve(list); } } }
};
var context = vm.createContext({ window: window, Promise: Promise });
["catalog.js", "apps.js"].forEach(function (name) {
    vm.runInContext(fs.readFileSync(path.join(root, name), "utf8"), context, { filename: name });
});
window.APL.loadApps(true).then(function (apps) {
    var ids = Array.prototype.map.call(apps, function (app) { return app.id; });
    assert(ids.indexOf("org.tizen.apple.apple-music") !== -1, "native Apple Music must appear");
    assert(ids.indexOf("org.tizen.apple.apple-music-dummy") === -1, "dummy must remain hidden");
    assert(ids.indexOf("org.tizen.unrelated") === -1, "unrelated system apps must remain hidden");
    assert(ids.indexOf("ABCDEFGHIJ.Player") !== -1, "ordinary installed apps must remain visible");
    assert.strictEqual(apps.filter(function (app) { return app.id === "org.tizen.apple.apple-music"; })[0].key, "applemusic");
    console.log("App discovery regression passed");
}).catch(function (error) {
    console.error(error);
    process.exitCode = 1;
});
