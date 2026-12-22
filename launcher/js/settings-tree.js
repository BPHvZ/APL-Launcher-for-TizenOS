/* ============================================================
   settings-tree.js — content of the Settings app.

   Apple TV layout, content = the screen's Samsung menus
   (Tizen One UI, Smart Monitor M8), taken from videos of
   "All Settings": Picture, Gaming, Sound, Connection,
   Advanced Features, General & Privacy, Support.

   Entry types:
     menu    -> submenu
     info    -> value read live from the screen (read-only)
     toggle  -> launcher preference On / Off (real)
     choice  -> launcher preference with several choices (real)
     volume  -> real volume (◀ ▶ to adjust); mute -> real mute
     action  -> immediate action (real)
     tv      -> real picture setting of the screen (◀ ▶ to adjust)
     tvmode  -> real picture mode; game -> real Game Mode
     native  -> other real setting of the screen: slider, or list of values
     samsung -> the Samsung settings, a single row: the fallback for what
                the screen does not let the launcher do.
   ============================================================ */
(function (global) {
    "use strict";

    var APL = global.APL, sys = APL.sys;

    function menu(label, icon, children, desc) { return { type: "menu", label: label, icon: icon, children: children.filter(Boolean), desc: desc }; }   // null: not on this screen
    function info(label, get, desc) { return { type: "info", label: label, get: get, desc: desc }; }
    function toggle(label, key, desc) { return { type: "toggle", label: label, key: key, desc: desc }; }
    function choice(label, key, options, desc, apply) { return { type: "choice", label: label, key: key, options: options, desc: desc, apply: apply }; }
    function action(label, run, desc, icon) { return { type: "action", label: label, run: run, desc: desc, icon: icon }; }
    /* A page whose rows are read when it opens (settings.js "dynamic") */
    function dynamic(label, load, desc) { return { type: "dynamic", label: label, load: load, desc: desc }; }
    /* The pictures of the USB stick, each one a row: OK makes it the wallpaper (genart.js APL.wallpapers) */
    function usbPictures() {
        return APL.wallpapers.usbList().then(function (files) {
            return files.map(function (f) {
                return action(f.name, function (done) {
                    APL.toast(APL.t("Adding {name}…", { name: f.name }));
                    APL.wallpapers.importPicture(f).then(function (name) {
                        APL.toast(APL.t("Wallpaper: {name}", { name: name }), true);
                        if (done) done();
                    }, function (e) { APL.toast((e && e.message) || APL.t("The picture could not be read.")); });
                }, f.folder);
            });
        });
    }
    /* A row that only works through Vetro: without it on the screen, it says so (settings.js, needsVetro). */
    // (1.4.3) Clock: Automatic, then the time with each shift from -3 h to +3 h, as the Home Screen writes it
    function hhmm(d) {
        var h = d.getHours(), m = (d.getMinutes() < 10 ? "0" : "") + d.getMinutes();
        return sys.pref("clock24") ? (h < 10 ? "0" : "") + h + ":" + m : ((h % 12) || 12) + ":" + m + (h < 12 ? " AM" : " PM");
    }
    function shiftName(m) { if (!m) return "0 h"; var a = Math.abs(m), h = Math.floor(a / 60), r = a % 60; return (m < 0 ? "-" : "+") + (h ? h + " h" : "") + (r ? (h ? " " : "") + r + " min" : ""); }
    function clockChoices() {
        var l = [["auto", APL.t("Automatic") + " (" + hhmm(APL.clock.at("auto")) + ")"]];
        for (var m = -180; m <= 180; m += 30) l.push([m, hhmm(APL.clock.at(m)) + " (" + shiftName(m) + ")"]);
        return l;
    }
    function vetro(item) { item.vetro = true; return item; }
    /* Real setting of the screen (sys.native): slider without "options", otherwise a list of values. */
    function n(id, label, desc, options, format) { return { type: "native", id: id, label: label, desc: desc, options: options, format: format }; }
    var ON_OFF = [[0, APL.t("Off")], [1, APL.t("On")]];
    /* REAL picture setting, read and written directly on the screen (otherwise "Unavailable"). */
    function tv(id, label, desc) { return { type: "tv", id: id, label: label, desc: desc }; }
    /* Sound output and Bluetooth: the Audio panel of Control Center. */
    function openAudio() { APL.settings.close(); APL.controlCenter.openAudio(); }
    /* A theme or a place of the Aerial screen saver: OK shows or hides it. */
    function flag(label, token, desc) { return { type: "flag", label: label, token: token, desc: desc }; }
    function aerialPlaces() {
        var seen = {};
        (global.APL_AERIALS || []).forEach(function (a) { seen[a[0]] = true; });
        return Object.keys(seen).map(function (p) { return flag(APL.t(p), p); })
            .sort(function (a, b) { return a.label.localeCompare(b.label, APL.locale); });
    }

    /* Tint: 15 is neutral, below it more green, above it more red. */
    function tintText(v) { return v === 15 ? "0/0" : v < 15 ? APL.t("G{n}", { n: 15 - v }) : APL.t("tint|R{n}", { n: v - 15 }); }
    function signed(v) { return v > 0 ? "+" + v : String(v); }
    function balanceText(v) { return v === 10 ? APL.t("Center") : v < 10 ? APL.t("L{n}", { n: 10 - v }) : APL.t("R{n}", { n: v - 10 }); }
    function eqText(v) { return signed((v - 50) / 10); }
    function delayText(v) { return v + " ms"; }

    function confirmReset(title, message, run) {
        return function () {
            APL.alert({
                title: title, message: message, focus: 0,
                buttons: [{ label: APL.t("Cancel") }, { label: APL.t("Reset"), destructive: true, run: function () {
                    run().then(function () { APL.toast(APL.t("Settings restored"), true); }, function (e) { APL.toast(e.message); });
                } }]
            });
        };
    }

    function build() {
        var apps = ((APL.allApps && APL.allApps()) || []).filter(function (a) { return !a.virtual; });
        /* The language is fixed when the launcher starts (i18n.js): changing it reloads the launcher. */
        var language = sys.pref("language");

        return menu(APL.t("Settings"), "display", [

            action(APL.t("Control Center"), function () { APL.settings.close(); APL.controlCenter.open(); },
                APL.t("Also opens with the play/pause button on the remote, or by holding Home."), "sliders"),

            /* -------- Appearance -------- */
            menu(APL.t("Appearance"), "sun", [
                choice(APL.t("Theme"), "appearance", [["light", APL.t("Light")], ["dark", APL.t("Dark")], ["auto", APL.t("Automatic")]],
                    APL.t("Light or dark for backgrounds and menus. Automatic switches to dark at sunset and to light at sunrise.")),
                menu(APL.t("Top Shelf"), "photo", [
                    toggle(APL.t("What You're Watching"), "hubShelf",
                        APL.t("Continue Watching from Plex, your Spotify mixes… for the apps that share them with Samsung's home screen.")),
                    choice(APL.t("Continue Watching"), "continueStyle",
                        [["cards", APL.t("Cards")], ["wall", APL.t("Full Screen")], ["off", APL.t("Off")]],
                        APL.t("What you were watching in Stremio, Nuvio, APL TV and the IPTV apps: as cards over the Top Shelf, in full screen on the wall (◀ ▶ through them, OK to resume), or not at all.")),
                    toggle(APL.t("What's Popular"), "liveShelf",
                        APL.t("Trending films, series and videos on each service, top albums, games, sports. Films and series need a TMDB key, videos a YouTube key (see Online Services).")),
                    // LG: always on (webos.js allAges)
                    APL.platform && APL.platform.allAges ? null : toggle(APL.t("Family Friendly"), "shelfFamily",
                        APL.t("What's Popular leaves out what is for adults: films and series rated 16 and above, music videos and age-restricted videos. Per profile.")),
                    choice(APL.t("Otherwise"), "shelfArt",
                        [["sheets", APL.t("Sheets of Light")], ["logo", APL.t("Large Logo")], ["wall", APL.t("Wallpaper")], ["black", APL.t("Black")]],
                        APL.t("Apps with their own artwork keep it (YouTube, Netflix, Steam…). For the others: soft sheets of light in their colors, or their logo on a halo of their color. Wallpaper: the one chosen below behind every app. Black: plain dark behind every app, artwork included."),
                        function () { if (APL.restyleArt) APL.restyleArt(); }),
                    /* One picture or gradient behind every app (genart.js APL.wallpapers): choosing one turns
                       Otherwise to Wallpaper */
                    choice(APL.t("Wallpaper"), "shelfWall",
                        function () { return (APL.wallpapers ? APL.wallpapers.list() : []).map(function (w) { return [w.id, w.name]; }); },
                        APL.t("Behind every app, instead of their pictures: your own pictures, Apple's Aerial videos, a drawn backdrop or a colour gradient."),
                        function () { APL.sys.setPref("shelfArt", "wall"); if (APL.restyleArt) APL.restyleArt(); }),
                    APL.wallpapers && APL.wallpapers.canImport() ?
                        dynamic(APL.t("Add a Picture From a USB Stick"), usbPictures,
                            APL.t("The pictures of the USB stick plugged into the screen: OK on one makes it the wallpaper, the size of the screen. Twelve are kept.")) : null,
                    menu(APL.t("Online Services"), "globe", [
                        // (1.4.2) without one, What's Popular comes through APL Suite's data server (liveshelf.js)
                        info(APL.t("TMDB Key"), function () {
                                var k = APL.live && APL.live.keys();
                                return k && k.tmdb ? APL.t("Configured") : k && k.tmdbServer ? APL.t("Not needed") : APL.t("Missing");
                            },
                            APL.t("Optional: films and series in What's Popular come through APL Suite's server. A key of your own, set in APL Launcher Setup, is used first.")),
                        info(APL.t("YouTube Key"), function () { return APL.live && APL.live.keys().youtube ? APL.t("Configured") : APL.t("Missing"); },
                            APL.t("Optional: trending videos in TizenTube's Top Shelf.")),
                        info(APL.t("Fanart.tv Key"), function () { return APL.live && APL.live.keys().fanart ? APL.t("Configured") : APL.t("Missing"); },
                            APL.t("Optional: HD backgrounds for movies and shows. Set it in APL Launcher Setup.")),
                        // (1.3.16) or typed on the phone (js/phone.js)
                        action(APL.t("Type the Keys on Your Phone"), function () { if (APL.phone) APL.phone.open(); },
                            APL.t("Shows a code: scan it with your phone and type the keys there."), "phone")
                    ], APL.t("The keys are set in APL Launcher Setup on the PC, or typed on your phone."))
                ], APL.t("The Top Shelf shows the first one available, top to bottom. Turn one off to skip it.")),
                toggle(APL.t("Visual Effects"), "visualEffects", APL.t("Blur and glass. Prettier but slower: off by default so the screen stays smooth.")),
                toggle(APL.t("Trailers in Full Screen"), "trailers",
                    APL.t("A muted trailer of the title on the wall, two seconds after ▲, in full screen. Needs a TMDB key. Nothing is fetched while you browse.")),
                toggle(APL.t("Trailer Sound"), "trailerSound",
                    APL.t("The trailers in full screen with their sound, in the screen's language when there is one. Off: muted, as on Apple TV.")),
                toggle(APL.t("Slow Background Motion"), "bgMotion", APL.t("A slow camera move over the Home Screen images. Pretty, but it keeps the screen very busy and slows everything else down.")),
                /* The weather in the clock pill (weather.js), for a city typed with the screen's keyboard */
                menu(APL.t("Weather"), "sun", [
                    toggle(APL.t("Show the Weather"), "weather", APL.t("The temperature and the sky next to the clock, from Open-Meteo (no key, no account).")),
                    info(APL.t("City"), function () { var p = APL.weather && APL.weather.place(); return p ? p.name + (p.region ? ", " + p.region.split(", ").pop() : "") : APL.t("No city yet"); }),   // the city and its country: the region did not fit (M8)
                    action(APL.t("Choose the City"), function () { if (APL.weather) APL.weather.pickCity(); },
                        APL.t("Type the city with the screen's keyboard, then pick it in the list."), "search")
                ], APL.t("The weather next to the clock."))
            ], APL.t("Theme, Top Shelf, visual effects.")),

            /* -------- Home Screen -------- */
            menu(APL.t("Home Screen"), "grid", [
                menu(APL.t("Show on Home Screen"), "apps", [
                    // The launcher's own Smart Hub tile first: the way out to Samsung's home
                    { type: "hide", label: "Smart Hub", id: "apl.samsunghome",
                      desc: APL.t("A tile that opens Samsung's Smart Hub, the way out now that the Home button opens the launcher. Press Home there to come back.") }
                ].concat(apps.map(function (a) {
                    return { type: "hide", label: a.name, id: a.id, desc: APL.t("OK to show or hide “{name}” on the Home Screen.", { name: a.name }) };
                })), APL.t("Choose the apps shown on the Home Screen.")),
                info(APL.t("Rearrange"), function () { return APL.t("Hold OK"); },
                    APL.t("On the Home Screen, hold OK on an app: Edit Home Screen, Hide App or Delete App.")),
                action(APL.t("Reset Home Screen"), function () {
                    if (APL.resetHomeOrder) APL.resetHomeOrder();
                    APL.toast(APL.t("Original layout restored"), true);
                }, APL.t("Puts the apps back in their original order (your apps, Settings, Sources, then the others)."), "reset"),
                choice(APL.t("Apps per Row"), "appsPerRow", [[5, "5"], [6, "6"], [7, "7"]],
                    APL.t("In the dock and in every row below. 5: bigger tiles, 7: more apps with a Top Shelf.")),
                toggle(APL.t("Search Hidden Apps"), "searchHidden",
                    APL.t("Search also finds the apps hidden from the Home Screen. Off: only what the Home Screen and its folders show.")),
                toggle(APL.t("Full Screen Hint"), "showHint", APL.t("Shows “Press ▲ for full screen” on the Home Screen.")),
                toggle(APL.t("Return to the Launcher"), "homeReturn", APL.t("When an app closes, the screen comes back here instead of the Samsung home screen."))
            ], APL.t("The apps shown, their order, and coming back here.")),

            /* -------- Remote and Devices -------- */
            menu(APL.t("Remote and Devices"), "remote", [
                choice(APL.t("Play/Pause Button"), "pauseKey", [["controlcenter", APL.t("Control Center")], ["playpause", APL.t("Play and Pause")]],
                    APL.t("What the play/pause button does while an app is in front: open the Control Center over it, or play and pause in the app. On the Home Screen it always opens the Control Center, and holding Home opens it everywhere.")),
                choice(APL.t("Home in APL TV"), "apltvHome", [[true, APL.t("APL TV's Home first")], [false, "APL Launcher"]],
                    APL.t("Home in APL TV: first back to APL TV's Home page, the video going on in the corner; Home there opens APL Launcher. Home twice still shows the open apps.")),
                vetro(action(APL.t("Set Up the Remote Buttons"), function () { APL.overlay.setUpButtons(); },
                    APL.t("Sends Home and ⏯ to APL Launcher in Vetro, as APL Launcher Setup does. For a launcher installed from a phone with Apps2Samsung, or when Home opens Samsung's home again."), "remote")),
                vetro(action(APL.t("Give Home Back to Samsung"), function () { APL.overlay.giveHomeBack(); },
                    APL.t("Home opens Samsung's home again and the screen starts as before. APL Launcher stays installed, and Set Up the Remote Buttons brings it back."), "reset")),
                vetro(action(APL.t("Alexa on the Microphone Button"), function () { APL.settings.close(); APL.services.alexaMic(); },
                    APL.t("Do this once: in the Voice menu, choose Amazon Alexa and sign in to your Amazon account. Then hold the microphone button on the remote and talk to Alexa."), "mic")),
                toggle("Alexa (Echo Dot)", "alexaBridge", APL.t("Say “Alexa, discover my devices” once. Then: “Alexa, turn on TizenTube”, “Alexa, turn off the screen”, “Alexa, turn on the AirPods”, “Alexa, turn on game mode”.")),
                action("Bluetooth", openAudio, APL.t("Connect or pair AirPods, headphones or a speaker."), "bluetooth")
            ], APL.t("The remote's buttons, Alexa, Bluetooth.")),

            /* -------- Account -------- */
            menu(APL.t("Users and Accounts"), "person", [
                action(APL.t("Household Profiles"), function () { APL.settings.close(); if (APL.profilesUI) APL.profilesUI.open(); },
                    APL.t("Choose, add, rename or delete a profile. Each one keeps its own Home Screen, preferences and recent apps."), "person"),
                info(APL.t("Current Profile"), function () { return sys.pref("profileName") || "—"; }, APL.t("The profile chosen at the top right."))
            ], APL.t("Household profiles.")),

            /* -------- Picture (everything seen in the videos) -------- */
            menu(APL.t("Picture"), "display", [
                { type: "tvmode", label: APL.t("Picture Mode"), desc: APL.t("Dynamic, Standard, Eco, Movie. Changes right away. Each mode keeps its own settings.") },
                tv("backlight", APL.t("Backlight"), APL.t("Screen brightness. ◀ ▶ to adjust, live.")),
                tv("contrast", APL.t("Contrast"), APL.t("◀ ▶ to adjust, live.")),
                tv("sharpness", APL.t("Sharpness"), APL.t("◀ ▶ to adjust, live.")),
                tv("color", APL.t("Color"), APL.t("Color saturation. ◀ ▶ to adjust, live.")),
                menu(APL.t("Eye Care"), "sparkle", [
                    n("eyeSaver", APL.t("Eye Saver Mode"), APL.t("Reduces blue light."), ON_OFF),
                    n("adaptive", APL.t("Adaptive Picture"), APL.t("Adjusts the picture to the light in the room."), ON_OFF)
                ], APL.t("Eye protection and adaptive picture.")),
                menu(APL.t("Expert Settings"), "sliders", [
                    n("tint", APL.t("Tint (G/R)"), APL.t("◀ ▶ to adjust, live."), null, tintText),
                    n("contrastUp", APL.t("Contrast Enhancer"), APL.t("Adjusts the picture's contrast automatically."), [[0, APL.t("Disabled")], [1, APL.t("Low")], [3, APL.t("High")]]),
                    n("shadow", APL.t("Shadow Detail"), APL.t("Brightens or darkens the dark areas."), null, signed),
                    n("gamma", APL.t("Gamma"), APL.t("BT.1886 curve: darker or brighter in the midtones."), null, signed),
                    n("colorSpace", APL.t("Color Space"), APL.t("Auto follows the source, Native uses all the colors of the screen."), [[0, APL.t("Auto")], [1, APL.t("Native")]]),
                    n("colorTone", APL.t("Color Tone"), APL.t("Cool leans blue, warm leans red."), [[1, APL.t("Cool")], [2, APL.t("Standard")], [5, APL.t("Warm1")], [6, APL.t("Warm2")]]),
                    n("clarity", APL.t("Picture Clarity"), APL.t("Smooths moving pictures."), [[0, APL.t("Disabled")], [2, APL.t("Auto")], [4, APL.t("Custom")]]),
                    n("blur", APL.t("Blur Reduction"), APL.t("In Custom mode."), null),
                    n("judder", APL.t("Judder Reduction"), APL.t("In Custom mode."), null),
                    action(APL.t("Reset Picture"), confirmReset(APL.t("Reset Picture?"), APL.t("Restores the factory values of the current picture mode, brightness included."), function () { return sys.native.reset("ResetPicture"); }),
                        APL.t("Restores all picture settings to their default values."), "reset")
                ], APL.t("Fine-tuning of the picture.")),
                info(APL.t("Screen Resolution"), sys.display),
                info("HDR", function () { return sys.hdr(); })
            ], APL.t("Picture Mode, colors and fine-tuning.")),

            /* -------- Gaming -------- */
            menu(APL.t("Gaming"), "gamepad", [
                { type: "game", label: APL.t("Game Mode"), desc: APL.t("Reduces latency for consoles and PCs on HDMI and USB-C. OK to change.") },
                // (1.3.16) #76, done by APL Overlay (overlay/GameInputs.cs)
                vetro(toggle(APL.t("Game Mode per Input"), "gameInputs",
                    APL.t("Each input keeps its own Game Mode: turn it on once on your console's input, and it comes back on every time you switch to it, and off on the others.")))
            ], APL.t("Game Mode.")),

            /* -------- Sound -------- */
            menu(APL.t("Sound"), "speaker", [
                { type: "volume", label: APL.t("Volume"), desc: APL.t("◀ ▶ to adjust. The screen's real setting.") },
                { type: "mute", label: APL.t("Mute"), desc: APL.t("Turns the sound off or back on.") },
                toggle(APL.t("Sound Effects"), "uiSounds", APL.t("Little clicks when moving through the menus, like on Apple TV.")),
                info(APL.t("Digital Output Audio Format"), function () { return sys.audio.outputMode(); }),
                action(APL.t("Sound Output"), openAudio, APL.t("Screen speakers, AirPods, Bluetooth headphones and speakers."), "speaker"),
                n("soundMode", APL.t("Sound Mode"), APL.t("Amplify boosts voices and volume."), [[1, APL.t("Standard")], [5, APL.t("Amplify")]]),
                n("autoVolume", APL.t("Auto Volume"), APL.t("Evens out the volume between sources."), [[0, APL.t("Disabled")], [1, APL.t("Normal")], [2, APL.t("Night")]]),
                menu(APL.t("Expert Settings"), "sound", [
                    n("balance", APL.t("Balance"), APL.t("◀ ▶ toward the left or the right."), null, balanceText),
                    n("eq0", APL.t("Equalizer: 100 Hz"), APL.t("Bass."), null, eqText),
                    n("eq1", APL.t("Equalizer: 300 Hz"), "", null, eqText),
                    n("eq2", APL.t("Equalizer: 1 kHz"), APL.t("Voices."), null, eqText),
                    n("eq3", APL.t("Equalizer: 3 kHz"), "", null, eqText),
                    n("eq4", APL.t("Equalizer: 10 kHz"), APL.t("Treble."), null, eqText),
                    action(APL.t("Reset Equalizer"), confirmReset(APL.t("Reset Equalizer?"), APL.t("All bands go back to the center."), function () { return sys.native.reset("ResetEqualizer"); }), "", "reset"),
                    n("delay", APL.t("Digital Output Audio Delay"), APL.t("Fixes the lag between picture and sound."), null, delayText),
                    n("earc", APL.t("HDMI-eARC Mode"), APL.t("For a soundbar on HDMI-eARC."), ON_OFF),
                    n("feedback", APL.t("Sound Feedback"), APL.t("The sounds of the Samsung menus."), [[0, APL.t("Disabled")], [1, APL.t("Low")], [2, APL.t("Medium")], [3, APL.t("High")]])
                ], APL.t("Balance, equalizer, eARC, audio delay."))
            ], APL.t("Sound Output, Sound Mode, equalizer.")),

            /* -------- Screen Saver (launcher) -------- */
            menu(APL.t("Screen Saver"), "photo", [
                choice(APL.t("Start After"), "screensaverDelay",
                    [[0, APL.t("Never")], [2, APL.t("2 minutes")], [5, APL.t("5 minutes")], [10, APL.t("10 minutes")], [15, APL.t("15 minutes")], [30, APL.t("30 minutes")]],
                    APL.t("Idle time on the Home Screen before the screen saver starts.")),
                choice(APL.t("Type"), "screensaverStyle", [["aerial", APL.t("Aerial (Apple videos)")], ["art", APL.t("App artwork")], ["clock", APL.t("Large clock over the artwork")], ["dark", APL.t("Clock on black")]],
                    APL.t("Aerial: the Apple TV flyover videos, streamed live (China, Hawaii, London, space station…). Without a network, it switches to the app artwork.")),
                choice(APL.t("Move the Clock"), "screensaverClockMove",
                    [[0, APL.t("Off")], [1, APL.t("Every minute")], [2, APL.t("Every 2 minutes")], [3, APL.t("Every 3 minutes")], [4, APL.t("Every 4 minutes")], [5, APL.t("Every 5 minutes")]],
                    APL.t("For OLED screens: the clock goes round the four corners, a few pixels off each time, so no spot stays lit for hours.") +
                    (APL.sys.isOled && APL.sys.isOled() ? " " + APL.t("This screen is an OLED: it's on unless you turn it off.") : "")),
                menu(APL.t("Aerial Themes"), "photo", [
                    flag(APL.t("Cities"), "cityscape", APL.t("New York, London, Hong Kong, Dubai…")),
                    flag(APL.t("Earth from Space"), "space", APL.t("Views from the International Space Station.")),
                    flag(APL.t("Underwater"), "underwater", APL.t("The seabed, sea animals and aquatic plants.")),
                    flag(APL.t("Landscapes"), "landscape", APL.t("China, Hawaii, Grand Canyon, Iceland, Yosemite…")),
                    menu(APL.t("Choose Places"), "photo", aerialPlaces(), APL.t("Hides the places you don't want to see."))
                ], APL.t("Choose what the screen saver shows.")),
                action(APL.t("Preview"), function () { APL.settings.close(); if (APL.screensaver) APL.screensaver.start(); }, APL.t("Starts the screen saver now. Press any button to exit."))
            ], APL.t("Apple TV–style screen saver.")),

            /* -------- Connection -------- */
            menu(APL.t("Connection"), "wifi", [
                menu(APL.t("Network"), "wifi", [
                    info(APL.t("Status"), function () { return sys.network().connected ? APL.t("Connected") : APL.t("Disconnected"); }),
                    info(APL.t("Connection Type"), function () { return sys.network().type; }),
                    info(APL.t("Network Name"), function () { return sys.network().ssid; }),
                    info(APL.t("Signal Strength"), function () { var n = sys.network(); return n.type === "Wi-Fi" ? n.signal + " / 5" : "—"; }),
                    info(APL.t("IP Address"), function () { return sys.network().ip; }),
                    info(APL.t("MAC Address"), function () { return sys.network().mac; }),
                    info(APL.t("Gateway"), function () { return sys.network().gateway; }),
                    info(APL.t("DNS Server"), function () { return sys.network().dns; })
                ], APL.t("Network status and addresses.")),
                action("AirPlay", function () { APL.settings.close(); APL.controlCenter.openAirPlay(); }, APL.t("Stream from an iPhone, iPad or Mac."), "airplay"),
                menu("HDMI", "hdmi", [
                    n("hdmiBlack", APL.t("HDMI Black Level"), APL.t("Change it if blacks look gray or crushed."), [[0, APL.t("Normal")], [1, APL.t("Auto")], [2, APL.t("Low")]])
                ], APL.t("HDMI input settings."))
            ], APL.t("Network, AirPlay, HDMI.")),

            /* -------- Apps -------- */
            menu(APL.t("Apps"), "apps", [
                toggle(APL.t("Find Logos and Artwork Online"), "autoArt",
                    APL.t("The launcher finds each app's logo and artwork on its own (Apple's App Store, TMDB), even for apps installed later. Otherwise, it makes them from the app's icon.")),
                action(APL.t("Search for Artwork Again"), function () {
                    if (APL.refreshArt) APL.refreshArt();
                    APL.toast(APL.t("Searching for artwork in the background…"), true);
                }, APL.t("Clears the artwork found and searches again for all apps."), "reset"),
                info(APL.t("Installed Apps"), function () { return String(apps.length); }),
                action(APL.t("Home Assistant"), function () {
                    APL.settings.close();
                    if (APL.ha && APL.ha.connect) APL.ha.connect();
                    else if (APL.ha) APL.ha.open();
                },
                    APL.t("Adds a Home app. Paste a long-lived access token into the connect screen once, on the TV (Profile, Security, Long-lived access tokens), and the tile opens it from then on. Nothing to set on the PC.")),
                // (1.3.16) the address and token typed on the phone instead (#85)
                action(APL.t("Connect Home Assistant From Your Phone"), function () { APL.settings.close(); if (APL.phone) APL.phone.open(); },
                    APL.t("Shows a code: scan it with your phone, and type Home Assistant's address and token there instead of with the remote."), "phone"),
                vetro(toggle(APL.t("Close Unused Apps"), "idleClose",
                    APL.t("An app left in the background for more than 10 minutes closes on its own, TizenTube included: the screen keeps its memory and stays smooth. The app in front is never closed, nor are the Home Screen, the TV inputs and AirPlay."))),
                // (1.3.16) APL TV comes back at once from the launcher instead of starting over (#88)
                vetro(toggle(APL.t("Keep APL TV Open"), "keepApltv",
                    APL.t("APL TV stays open behind the launcher, so it comes back at once where you left it. Close Unused Apps and Free Up Memory leave it alone. It keeps about 150 MB of memory."))),
                vetro(action(APL.t("Free Up Memory"), function () { APL.freeMemory(); },
                    APL.t("Closes the apps left open behind the launcher (Netflix, Disney+, Samsung's YouTube…). They reopen normally, but start over from the beginning. TizenTube stays ready."), "reset"))
            ], APL.t("Artwork found online, apps left open, memory.")),

            /* -------- General & Privacy -------- */
            menu(APL.t("General & Privacy"), "sliders", [
                choice(APL.t("Language"), "language", [["auto", APL.t("Automatic")], ["en", "English"], ["fr", "Français"], ["ms", "Bahasa Melayu"], ["pl", "Polski"], ["tr", "Türkçe"], ["pt", "Português (Brasil)"], ["de", "Deutsch"], ["es", "Español"]],
                    APL.t("Automatic follows the screen's language. The launcher restarts to apply it."),
                    function (v) { if (v !== language) setTimeout(function () { global.location.reload(); }, 400); }),
                toggle(APL.t("24-Hour Time"), "clock24", APL.t("Time format on the Home Screen and in Control Center.")),
                /* (1.4.3, Reddit) some Samsung TVs give their apps a time an hour off their own clock: js/clock.js corrects
                   the ones it is sure of, the right time is chosen here on the others. Each choice says the time it makes */
                APL.clock ? choice(APL.t("Clock"), "clockShift", clockChoices,
                    APL.t("The time the launcher shows. Some TVs give their apps a time an hour off their own clock: choose the right one here. The launcher restarts with it."),
                    function () { setTimeout(function () { global.location.reload(); }, 400); }) : null,
                // (1.3.16) #85, #71: typed on the phone, and a copy of the settings kept there (js/phone.js)
                action(APL.t("From Your Phone"), function () { if (APL.phone) APL.phone.open(); },
                    APL.t("A page on your phone: Home Assistant's address and token, the API keys, and a copy of your settings (app order, hidden apps, profiles, appearance) to keep and to send back after a reset."), "phone"),
                n("homeApp", APL.t("Start on APL Launcher"), APL.t("The screen opens APL Launcher at power-on, about a second after the picture, instead of the TV input. Off: the screen starts as before."), ON_OFF),
                choice(APL.t("At Power-On"), "startApp", [["launcher", "APL Launcher"], ["apltv", "APL TV"]],
                    APL.t("What the screen shows when it is turned on (not after standby): APL Launcher, or APL TV with the launcher already loaded behind it. Needs Start on APL Launcher (Samsung, LG) or APL Launcher as the Home app (Android).")),
                vetro(toggle(APL.t("Close Apps at Start-Up"), "bootCleanup", APL.t("Once per full power-on, closes what the system opens on its own: Netflix, TV Plus, Disney+, Samsung Internet, Art Mode, the pieces of the Samsung home screen and the blocked services. Frees about 350 MB."))),
                menu(APL.t("Power and Energy Saving"), "leaf", [
                    n("ecoSensor", APL.t("Brightness Optimization"), APL.t("Lowers the brightness in a dark room."), ON_OFF),
                    n("energy", APL.t("Power Saving Mode"), APL.t("Reduces power consumption."), ON_OFF)
                ], APL.t("Brightness and power consumption.")),
                menu(APL.t("Accessibility"), "access", [
                    toggle(APL.t("Reduce Motion"), "reduceMotion", APL.t("Removes the launcher's zooms and fades."))
                ], APL.t("Launcher animations.")),
                menu(APL.t("Samsung Services"), "shield", [
                    vetro(action(APL.t("Block All"), function () { APL.services.cutAll(); },
                        APL.t("Stops the Samsung services below from starting. They go away at the screen's next full restart. Nothing is uninstalled."), "shield")),
                    action(APL.t("Restore All"), function () { APL.services.restoreAll(); },
                        APL.t("Brings back what was blocked here, at the screen's next start-up."), "reset")
                ].concat(APL.services.groups.map(function (g) {
                    return { type: "service", label: g.label, group: g, desc: g.desc };
                })), APL.t("Stops what the launcher no longer needs from starting.")),
                { type: "samsung", label: APL.t("Samsung Settings"), desc: APL.t("For what the screen keeps for its own menus: changing Wi-Fi, time, language, Samsung account, parental controls, privacy, reset.") }
            ], APL.t("Clock, start-up, energy, accessibility, Samsung Settings.")),

            /* -------- Support -------- */
            menu(APL.t("Support"), "info", [
                menu(APL.t("Launcher Update"), "update", [
                    info(APL.t("Version"), function () {
                        var u = APL.updater;
                        return u ? (u.fromBundle() ? APL.t("{v} (auto-update)", { v: u.running() }) : u.running()) : sys.version;
                    }, APL.t("The version running. “auto-update”: downloaded on its own from GitHub.")),
                    toggle(APL.t("Automatic updates"), "autoUpdate",
                        APL.t("The launcher checks GitHub every 6 hours and installs the new version on its own. Nothing to do on the PC.")),
                    action(APL.t("Check for Update"), function () { if (APL.updater) APL.updater.check(true); },
                        APL.t("Checks right away for a new version."), "update"),
                    action(APL.t("Go Back to the Installed Version"), function () { if (APL.updater) APL.updater.reset(); },
                        APL.t("Forgets the downloaded updates and goes back to the version installed by APL Launcher Setup."), "reset")
                ], APL.t("Automatic updates from GitHub.")),
                action(APL.t("Support APL Launcher"), function () { APL.showSupport(); },
                    APL.t("APL Launcher is free and made by one person. If you like it, you can become a Supporter on aplsuite.com: OK shows a code to scan with your phone."), "sparkle"),
                menu(APL.t("About This Screen"), "info", [
                    info(APL.t("Name"), function () { return sys.product().name; }),
                    info(APL.t("Model"), function () { return sys.product().model; }),
                    info(APL.t("Software Version"), function () { return sys.product().firmware; }),
                    info(APL.t("Tizen Version"), function () { return sys.product().tizen; }),
                    info(APL.t("Resolution"), sys.display),
                    info(APL.t("Storage"), sys.storage),
                    info(APL.t("IP Address"), function () { return sys.network().ip; }),
                    info(APL.t("Link to Vetro"), function () { return sys.vetroLink(); },
                        APL.t("How the launcher talks to Vetro. Through the bridge it reads the screen's settings; without it, orders still go out but the settings show Unavailable.")),
                    // (1.3.16) Vetro built with another port that the search does not find (#75): chosen here
                    APL.platform ? null : choice(APL.t("Vetro Port"), "vetroPort",
                        [[0, APL.t("Automatic")]].concat([8099, 8000, 8080, 8088, 8090, 8097, 8098, 8100, 8888, 9000, 9090, 9099, 18099].map(function (p) { return [p, String(p)]; })),
                        APL.t("Automatic finds Vetro on its own. If Link to Vetro says it is unreachable and Vetro uses another port (shown in Vetro's own app), choose that port here.")),
                    info("APL Launcher", function () { return APL.t("Version {v}", { v: sys.version }); }, APL.t("Created by Knikt (Gero Corp.)")),
                    info(APL.t("Sources"), function () { return "TMDB, YouTube, App Store, Apple Music"; },
                        APL.t("Movies and shows: This product uses the TMDB API but is not endorsed or certified by TMDB."))
                ], APL.t("Model, software and storage."))
            ], APL.t("Launcher updates, about.")),

            action(APL.t("Sources"), function () { APL.openSources(); },
                APL.t("Connected devices: HDMI, TV Access, SmartThings, Emby…"), "source"),
            action(APL.t("Sleep Now"), function () { sys.sleepNow().catch(function (e) { APL.toast(e.message); }); },
                APL.t("Turns off the screen."), "moon")

        ], APL.t("All the screen's settings, the Apple TV way."));
    }

    APL.settingsTree = build;
})(window);
