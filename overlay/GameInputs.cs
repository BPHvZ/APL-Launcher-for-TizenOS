using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Tizen.NUI;

namespace APL
{
    /// <summary>
    /// (1.3.16) Game Mode remembered per input (#76): turned on once while on HDMI 1, it comes back on every time
    /// the screen shows HDMI 1 again, and goes off on an input where it was off. Learned, not set up: while an input
    /// is in front its Game Mode is read now and then (whatever turned it on: the Control Center, Samsung's menu),
    /// and kept per input in the data folder (game-inputs, "13=1;14=0"). Inputs never learned are left alone until
    /// one is, then Game Mode goes off there (a console's input taught "on", the others are "off").
    /// The source is read from vconf while the source viewer is in front (TV 0, HDMI 1 to 4 = 13 to 16, as in
    /// launcher/js/sources.js), through Vetro when this app may not read it. A Game Mode the launcher was asked for
    /// just before (Sources, /tmp/apl-game-wanted, launcher/js/system.js) wins over the remembered one.
    /// Settings › Gaming › Game Mode per Input turns it off (apl_game_inputs).
    /// </summary>
    internal sealed class GameInputs
    {
        [DllImport("libvconf.so.0")] private static extern int vconf_get_int(string key, out int value);

        private const string Avoc = "busctl --system call org.tizen.tv.avoc /org/tizen/tv/avoc org.tizen.tv.avoc.AvOutputControl ";
        private const string SourceKey = "memory/system/source_type";
        private const string Viewer = "org.tizen.tv-viewer";
        private const string Wanted = "/tmp/apl-game-wanted";
        private const uint PollMs = 4000;                                       // the source, while an input is in front
        private static readonly TimeSpan Settle = TimeSpan.FromSeconds(25);     // Game Mode read only once the input settled
        private static readonly TimeSpan LearnEvery = TimeSpan.FromSeconds(20);
        private static readonly TimeSpan WantedFor = TimeSpan.FromSeconds(60);

        /// <summary>From the launcher's settings (apl_game_inputs): on unless it says otherwise.</summary>
        public bool On = true;

        private readonly string file;
        private readonly Dictionary<int, bool> memory = new Dictionary<int, bool>();
        private Timer timer;
        private string front = "";
        private int source = -1;
        private bool nativeRead = true, busy;
        private DateTime sourceSince = DateTime.MinValue, learnedAt = DateTime.MinValue;

        public GameInputs(string dataFolder)
        {
            file = System.IO.Path.Combine(dataFolder, "game-inputs");
            try
            {
                if (!File.Exists(file)) return;
                foreach (string pair in File.ReadAllText(file).Split(new[] { ';', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    string[] kv = pair.Split('=');
                    int s;
                    if (kv.Length == 2 && int.TryParse(kv[0].Trim(), out s) && s > 0) memory[s] = kv[1].Trim() == "1";
                }
            }
            catch (Exception) { }
        }

        /// <summary>The app now in front: the source is watched while the source viewer is.</summary>
        public void Front(string app)
        {
            front = app ?? "";
            if (front != Viewer)
            {
                timer?.Stop();
                source = -1;
                return;
            }
            if (timer == null)
            {
                timer = new Timer(PollMs);
                timer.Tick += delegate { Poll(); return true; };
            }
            timer.Start();
            Poll();
        }

        /// <summary>Game Mode changed from APL Overlay's own Control Center: kept for this input at once.</summary>
        public void Changed(bool on)
        {
            if (front == Viewer && source > 0) Remember(source, on);
        }

        private async void Poll()
        {
            if (busy || front != Viewer) return;
            busy = true;
            try
            {
                int s = await ReadSource();
                if (front != Viewer || s < 0) return;
                DateTime now = DateTime.UtcNow;
                if (s != source)
                {
                    source = s;
                    sourceSince = now;
                    if (s > 0 && On) await Apply(s);
                    return;
                }
                if (s > 0 && On && now - sourceSince > Settle && now - learnedAt > LearnEvery)
                {
                    learnedAt = now;
                    await Learn(s);
                }
            }
            catch (Exception ex) { Program.Note("game per input: " + ex.Message); }
            finally { busy = false; }
        }

        private async Task<int> ReadSource()
        {
            if (nativeRead)
            {
                try
                {
                    int value;
                    if (vconf_get_int(SourceKey, out value) == 0) return value;
                }
                catch (Exception) { }
                nativeRead = false;                  // refused to this app: through Vetro from now on
                Program.Note("game per input: the source is read through Vetro");
            }
            string output = await Vetro.Exec("vconftool get " + SourceKey + " 2>/dev/null");
            int at = output.IndexOf("value = ", StringComparison.Ordinal), s;
            if (at < 0) return -1;
            string rest = output.Substring(at + 8).Trim().Split(' ', '\n', '(')[0];
            return int.TryParse(rest, out s) ? s : -1;
        }

        /// <summary>The input's own Game Mode, once the screen accepts it there (a few seconds after the switch).</summary>
        private async Task Apply(int s)
        {
            bool want;
            if (!memory.TryGetValue(s, out want))
            {
                if (!memory.Values.Any(v => v)) return;          // nothing learned yet: the screen decides
                want = false;
            }
            try
            {
                if (File.Exists(Wanted) && DateTime.UtcNow - File.GetLastWriteTimeUtc(Wanted) < WantedFor) return;   // asked from the launcher just now
            }
            catch (Exception) { }
            string w = want ? "1" : "0";
            string output = await Vetro.Exec("for i in 1 2 3 4 5 6 7; do if [ \"$(" + Avoc + "CheckGameMode 2>/dev/null)\" = \"i 1\" ]; then " +
                                             "if [ \"$(" + Avoc + "GetGameMode i 0 2>/dev/null)\" = \"i " + w + "\" ]; then echo same; else " +
                                             Avoc + "SetGameMode ii 1 " + w + " >/dev/null 2>&1; echo set; fi; break; fi; sleep 2; done; true");
            if (output.Contains("set")) Program.Note("game per input: Game Mode " + (want ? "on" : "off") + " for input " + s);
            learnedAt = DateTime.UtcNow;
        }

        private async Task Learn(int s)
        {
            string output = await Vetro.Exec("echo gc $(" + Avoc + "CheckGameMode 2>/dev/null); echo gm $(" + Avoc + "GetGameMode i 0 2>/dev/null)");
            if (!output.Contains("gc i 1")) return;                  // not available on this input
            if (output.Contains("gm i 1")) Remember(s, true);
            else if (output.Contains("gm i 0")) Remember(s, false);
        }

        private void Remember(int s, bool on)
        {
            bool was;
            if (memory.TryGetValue(s, out was) && was == on) return;
            // Off on an input never taught: nothing to remember yet, the default does the same
            if (!on && !memory.ContainsKey(s) && !memory.Values.Any(v => v)) return;
            memory[s] = on;
            Program.Note("game per input: Game Mode " + (on ? "on" : "off") + " kept for input " + s);
            try { File.WriteAllText(file, string.Join(";", memory.Select(kv => kv.Key + "=" + (kv.Value ? "1" : "0")))); }
            catch (Exception) { }
        }
    }
}
