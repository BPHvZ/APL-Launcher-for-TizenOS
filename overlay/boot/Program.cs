using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using Tizen.Applications;

namespace APL.Boot
{
    /// <summary>
    /// APLauncher.Boot: after a full start-up (power cut, restart), the screen comes back on its last
    /// input (the aerial page, an HDMI input) or on Samsung's home, never on the launcher. The bridge
    /// (launcher/bridge/service.js) was meant to open it, but a web service's on-boot is dropped when
    /// the package is a hybrid one: the screen registers it with Onboot 0. A .NET service's is kept.
    ///
    /// Every second and a half during the first minutes, while Samsung's own screen is in front (the TV
    /// input, Samsung TV Plus, Samsung's home), this asks the system to show the launcher (an app-control
    /// launch: no Vetro needed, it may not be up yet). It stops once the launcher has stayed in front for
    /// half a minute (TV Plus can come up late), once another app is in front (the screen's "Autorun
    /// last app" opened it: that is the user's choice), or after a time limit.
    /// The launcher starts it as soon as it loads (launcher.js, startBootKeeper): with Start on APL
    /// Launcher it loads about a second after power-on, in the background, Autorun Smart Hub being off
    /// so that a wake goes back to the last app instead of Samsung's home. The on-boot start (~1 min)
    /// stays as a fallback. Started later than the boot window (by hand, a crash restart), it does nothing.
    ///
    /// At Power-On = APL TV (the launcher's setting, kept by APL Overlay in the data folder: start-app): once the
    /// launcher is there (loaded, so Home finds it warm), APL TV is opened over it, once. It is done when APL TV is in
    /// front; the launcher coming back after that is the user's choice (Home), never pushed away again.
    /// </summary>
    internal class Program : ServiceApplication
    {
        private const string Launcher = "APLauncher.Home";
        private const string Apltv = "APLTVMedia.TV";
        private const int ApltvWaitTicks = 8;     // the launcher back 12 s after APL TV was asked: left as it is
        private const string FullscreenKey = "memory/appfw/current_fullscreen_appid";
        private const double BootWindowS = 300;   // older than this: not a start-up
        private const int EveryMs = 1500;
        private const int LimitS = 240;           // give up after this long
        private const int StableTicks = 20;       // the launcher counts as there after 30 s in front
        private const int OtherTicks = 3;         // another app 4.5 s in front: the user's choice
        private const int MaxLaunches = 30;

        [DllImport("libvconf.so.0")] private static extern IntPtr vconf_get_str(string key);
        [DllImport("libc.so.6")] private static extern void free(IntPtr pointer);

        private Timer timer;
        private DateTime started;
        private int launches, inFront, elsewhere;
        private string lastSeen = null;
        private int done;
        private bool startApltv, apltvAsked;
        private int sinceAsked;

        protected override void OnCreate()
        {
            base.OnCreate();
            double up = Uptime();
            Note("start, uptime " + up.ToString("F0") + " s");
            if (up > BootWindowS) { Finish("not a start-up"); return; }
            started = DateTime.UtcNow;
            startApltv = ReadStartApp() == "apltv";
            if (startApltv) Note("at power-on: APL TV");
            timer = new Timer(Tick, null, 0, EveryMs);
        }

        private void Tick(object state)
        {
            if (done != 0) return;
            try
            {
                string fg = Foreground();
                if (fg != lastSeen) { Note("in front: " + (fg.Length > 0 ? fg : "(nothing)")); lastSeen = fg; }

                if (startApltv)
                {
                    if (fg == Apltv) { Finish("APL TV is in front"); return; }
                    if (apltvAsked && ++sinceAsked >= ApltvWaitTicks) { Finish("APL TV asked, " + (fg.Length > 0 ? fg : "nothing") + " in front: left as it is"); return; }
                    // The launcher is there (warm behind APL TV from now on): APL TV over it, once
                    if (fg == Launcher && !apltvAsked) { apltvAsked = true; OpenApltv(); return; }
                    if (fg == Launcher) return;
                }
                if (fg == Launcher)
                {
                    elsewhere = 0;
                    if (++inFront >= StableTicks) Finish("the launcher is in front");
                    return;
                }
                inFront = 0;

                if ((DateTime.UtcNow - started).TotalSeconds > LimitS) { Finish("time limit, " + launches + " launch(es)"); return; }

                if (IsSamsungScreen(fg))
                {
                    elsewhere = 0;
                    if (launches >= MaxLaunches) { Finish("too many launches"); return; }
                    launches++;
                    Note("opening the launcher (" + launches + ")");
                    // apl_action boot: not a Home press for the launcher (two launches close together
                    // would read as Home twice, the App Switcher)
                    var request = new AppControl { Operation = AppControlOperations.Default, ApplicationId = Launcher };
                    request.ExtraData.Add("apl_action", "boot");
                    AppControl.SendLaunchRequest(request);
                }
                else if (++elsewhere >= OtherTicks)
                {
                    Finish(fg + " stays in front: left as it is");
                }
            }
            catch (Exception ex) { Note("tick: " + ex.Message); }
        }

        private void OpenApltv()
        {
            try
            {
                Note("opening APL TV");
                AppControl.SendLaunchRequest(new AppControl { Operation = AppControlOperations.Default, ApplicationId = Apltv });
            }
            catch (Exception ex) { Note("APL TV: " + ex.Message + ", the launcher stays"); startApltv = false; }
        }

        /// <summary>At Power-On, as APL Overlay last saved it: "apltv" or "launcher" (the default, also without the file).</summary>
        private static string ReadStartApp()
        {
            try
            {
                string file = Path.Combine(Current.DirectoryInfo.Data, "start-app");
                return File.Exists(file) ? File.ReadAllText(file).Trim() : "launcher";
            }
            catch (Exception) { return "launcher"; }
        }

        /// <summary>What the screen shows by itself after a start-up, before any app is chosen.</summary>
        private static bool IsSamsungScreen(string app)
        {
            if (string.IsNullOrEmpty(app)) return true;
            return app == "org.tizen.tv-viewer" || app.Contains("csfs") || app.Contains("home.sidebar") ||
                   app.Contains("home.media") || app.Contains("coba.newhome") ||
                   app.Contains("tvplus");   // Samsung TV Plus: the TV input's channel on screens without a tuner (M8)
        }

        private void Finish(string why)
        {
            if (Interlocked.Exchange(ref done, 1) != 0) return;
            Note("done: " + why);
            try { timer?.Dispose(); } catch (Exception) { }
            try { Exit(); } catch (Exception ex) { Note("exit: " + ex.Message); }
        }

        private static string Foreground()
        {
            IntPtr text = vconf_get_str(FullscreenKey);
            if (text == IntPtr.Zero) return "";
            string app = Marshal.PtrToStringUTF8(text);
            free(text);
            return app ?? "";
        }

        private static double Uptime()
        {
            try { return double.Parse(File.ReadAllText("/proc/uptime").Split(' ')[0], System.Globalization.CultureInfo.InvariantCulture); }
            catch (Exception) { return 0; }
        }

        /// <summary>The package's data folder, shared with the Overlay (overlay.log): boot.log.</summary>
        private static void Note(string message)
        {
            try
            {
                string file = Path.Combine(Current.DirectoryInfo.Data, "boot.log");
                if (File.Exists(file) && new FileInfo(file).Length > 32768) File.Delete(file);
                File.AppendAllText(file, DateTime.Now.ToString("HH:mm:ss.fff") + " " + message + "\n");
            }
            catch (Exception) { }
        }

        private static void Main(string[] args)
        {
            new Program().Run(args);
        }
    }
}
