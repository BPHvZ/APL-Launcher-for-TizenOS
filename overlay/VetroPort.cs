using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace APL
{
    /// <summary>
    /// Vetro's port, found as the web bridge finds it (launcher/bridge/service.js): 8099, unless Vetro was built
    /// with another one (VETRO_PORT=… node build.cjs), which some people do because another app holds 8099
    /// (tizen-youtube; Reddit, 1.0.22). Then nothing answers on 8099, or another app does.
    /// Checked once per run with /status, in the background: requests never wait for it. When the port is not
    /// Vetro's, 8099 is tried, then every port open on the screen at once, and the one that answers like Vetro
    /// is kept in the package's data folder (vetro-port), shared by APL Overlay, the .NET bridge and the web
    /// bridge. Compiled into both the Overlay and the bridge (bridge/Bridge.csproj).
    /// (1.3.16) "8000 fixed" in that file: the port chosen in the launcher's Settings (Vetro Port), written by the
    /// bridge and used here without a search (#75: Vetro on 8000 never found on a Tizen 9 screen). The file is read
    /// again when it changes, so APL Overlay follows a choice made while it runs.
    /// </summary>
    internal static class VetroPort
    {
        internal const int Default = 8099;
        private static readonly int[] NotVetro = { 8001, 8002 };     // the screen's own remote API
        /// <summary>Tried when the open ports cannot be read.</summary>
        private static readonly int[] UsualPorts = { 8098, 8100, 8097, 9000, 9099, 8090, 8088, 8080, 8888, 9090, 8199, 18099,
                                                     8000, 8008, 8081, 8800, 8899, 9001, 9098, 10099 };   // the same as APL Launcher Setup; 8000: #75
        private static readonly TimeSpan ProbeConnect = TimeSpan.FromSeconds(1.5), ProbeAnswer = TimeSpan.FromSeconds(3);
        private static readonly TimeSpan RetryAfter = TimeSpan.FromSeconds(30);
        private const int MaxProbes = 64;
        private const string FileName = "vetro-port";

        private static int port, saved, checking, hint;
        private static bool checkedOk, fixedPort;
        private static long nextCheckTicks, fileTicks, fileReadTicks;
        private static string lastProblem = "", how = "default";
        private static Task running = Task.CompletedTask;
        private static readonly object Gate = new object();
        private static readonly List<int> others = new List<int>();

        /// <summary>Where a found port or a failed search is written (the Overlay's or the bridge's log). May stay null.</summary>
        internal static Action<string> Log;

        static VetroPort()
        {
            bool isFixed;
            saved = Remembered(out isFixed);
            if (saved == 0) saved = Default;
            port = saved;
            fixedPort = isFixed;
            if (isFixed) { checkedOk = true; how = "chosen in Settings"; }
            else if (saved != Default) how = "remembered";
        }

        /// <summary>The port to use now. The first call of the run, and the first after <see cref="Recheck"/>, starts the
        /// check in the background with the addresses <paramref name="hosts"/> gives.</summary>
        internal static int Current(Func<IList<string>> hosts)
        {
            Reload();
            if (!Volatile.Read(ref checkedOk) && DateTime.UtcNow.Ticks >= Interlocked.Read(ref nextCheckTicks) &&
                Interlocked.CompareExchange(ref checking, 1, 0) == 0)
            {
                lock (Gate) running = Task.Run(() => Check(hosts()));
            }
            return Volatile.Read(ref port);
        }

        /// <summary>(1.3.16) The port once the check that <see cref="Current"/> starts is over, waiting at most
        /// <paramref name="max"/>: the first request of a run went to 8099 while the search found 8000 a moment later,
        /// and every request after a refusal did the same (#75).</summary>
        internal static async Task<int> Ready(Func<IList<string>> hosts, TimeSpan max)
        {
            int p = Current(hosts);
            if (Volatile.Read(ref checkedOk)) return p;
            Task check;
            lock (Gate) check = running;
            if (!check.IsCompleted) await Task.WhenAny(check, Task.Delay(max));
            return Volatile.Read(ref port);
        }

        /// <summary>Vetro could not be reached on the port from any address: it may have moved, so it is looked for again.
        /// Not a port chosen in Settings: that one stays.</summary>
        internal static void Recheck() { if (!Volatile.Read(ref fixedPort)) Volatile.Write(ref checkedOk, false); }

        /// <summary>(1.3.16) For the bridge's /bridge-info (Settings › About › Link to Vetro): the port, how it was found,
        /// and why the last search failed, with the ports where another web server answered.</summary>
        internal static string Describe()
        {
            return "{\"port\":" + Volatile.Read(ref port) + ",\"portHow\":\"" + Clean(Volatile.Read(ref checkedOk) ? how : "not checked yet") +
                   "\",\"portProblem\":\"" + Clean(lastProblem) + "\",\"portFixed\":" + (Volatile.Read(ref fixedPort) ? "true" : "false") +
                   ",\"portHint\":" + Volatile.Read(ref hint) + "}";
        }
        private static string Clean(string s) { return (s ?? "").Replace("\\", "/").Replace("\"", "'"); }

        /// <summary>(1.3.16) The launcher's choice (Settings › Vetro Port), through the bridge: a port, used from now on
        /// without a search, or 0 to look for it again. <paramref name="hintPort"/>: the one APL Launcher Setup found
        /// from the PC (js/keys.local.js), tried right after the usual port.</summary>
        internal static void Choose(int chosen, int hintPort)
        {
            Volatile.Write(ref hint, Valid(hintPort) ? hintPort : 0);
            if (Valid(chosen))
            {
                if (!Volatile.Read(ref fixedPort) || chosen != Volatile.Read(ref port)) Log?.Invoke("Vetro's port chosen in Settings: " + chosen);
                Volatile.Write(ref port, chosen);
                Volatile.Write(ref fixedPort, true);
                Volatile.Write(ref checkedOk, true);
                how = "chosen in Settings";
                lastProblem = "";
                Write(chosen, true);
            }
            else if (Volatile.Read(ref fixedPort))
            {
                Log?.Invoke("Vetro's port: automatic again");
                Volatile.Write(ref fixedPort, false);
                Volatile.Write(ref port, Default);
                how = "default";
                Write(Default, false);
                Volatile.Write(ref checkedOk, false);
                Interlocked.Exchange(ref nextCheckTicks, 0);
            }
        }

        /// <summary>The file again when it changed (at most every 5 s): the bridge writes the launcher's choice there,
        /// and APL Overlay runs for days.</summary>
        private static void Reload()
        {
            long now = DateTime.UtcNow.Ticks;
            if (now - Interlocked.Read(ref fileReadTicks) < TimeSpan.TicksPerSecond * 5) return;
            Interlocked.Exchange(ref fileReadTicks, now);
            try
            {
                string file = FilePath();
                long t = File.Exists(file) ? File.GetLastWriteTimeUtc(file).Ticks : 0;
                if (t == Interlocked.Read(ref fileTicks)) return;
                Interlocked.Exchange(ref fileTicks, t);
                bool isFixed;
                int p = Remembered(out isFixed);
                if (isFixed)
                {
                    if (!Volatile.Read(ref fixedPort) || p != Volatile.Read(ref port)) Log?.Invoke("Vetro's port chosen in Settings: " + p);
                    Volatile.Write(ref port, p);
                    saved = p;
                    how = "chosen in Settings";
                    Volatile.Write(ref fixedPort, true);
                    Volatile.Write(ref checkedOk, true);
                }
                else if (Volatile.Read(ref fixedPort))
                {
                    Volatile.Write(ref fixedPort, false);
                    Volatile.Write(ref port, p == 0 ? Default : p);
                    saved = p == 0 ? Default : p;
                    how = p == 0 ? "default" : "remembered";
                    Volatile.Write(ref checkedOk, false);
                    Interlocked.Exchange(ref nextCheckTicks, 0);
                }
            }
            catch (Exception) { }
        }

        private enum Kind { Vetro, Other, Refused, Blocked }

        private static async Task Check(IList<string> hosts)
        {
            try
            {
                DateTime t0 = DateTime.UtcNow;
                int current = Volatile.Read(ref port);
                var tried = new List<int> { current };
                string host = null, why = null;
                // The first address that is not blocked (Tizen 9 refuses 127.0.0.1 to some apps, The Frame 2025 both loopback forms)
                lock (others) others.Clear();
                foreach (string h in hosts)
                {
                    Kind kind = await Probe(h, current);
                    if (kind == Kind.Blocked) continue;
                    if (kind == Kind.Vetro) { Found(current, null, t0); return; }
                    host = h;
                    why = (kind == Kind.Refused ? "nothing on " : "another app on ") + current;
                    break;
                }
                if (host == null) { GaveUp("no address reached"); return; }
                if (current != Default)
                {
                    tried.Add(Default);
                    if (await Probe(host, Default) == Kind.Vetro) { Found(Default, "usual port", t0); return; }
                }
                // (1.3.16) the port APL Launcher Setup found from the PC, before the search
                int hinted = Volatile.Read(ref hint);
                if (hinted != 0 && !tried.Contains(hinted))
                {
                    tried.Add(hinted);
                    if (await Probe(host, hinted) == Kind.Vetro) { Found(hinted, "found by APL Launcher Setup", t0); return; }
                }
                List<int> ports = ListeningPorts();
                string from = "open ports";
                if (ports.Count == 0) { ports = UsualPorts.ToList(); from = "usual ports"; }
                ports = ports.Where(p => !tried.Contains(p)).Take(MaxProbes).ToList();
                Kind[] kinds = await Task.WhenAll(ports.Select(p => Probe(host, p)));
                for (int i = 0; i < ports.Count; i++)
                    if (kinds[i] == Kind.Vetro) { Found(ports[i], "found among " + ports.Count + " " + from, t0); return; }
                if (from == "usual ports") { GaveUp(why + ", not among " + ports.Count + " " + from); return; }
                // (1.3.14) the open ports read here may not show Vetro's (Vetro on 8000 not found, #75): the usual ones too
                List<int> usual = UsualPorts.Where(p => !tried.Contains(p) && !ports.Contains(p)).Take(MaxProbes).ToList();
                Kind[] kinds2 = await Task.WhenAll(usual.Select(p => Probe(host, p)));
                for (int i = 0; i < usual.Count; i++)
                    if (kinds2[i] == Kind.Vetro) { Found(usual[i], "found among " + usual.Count + " usual ports", t0); return; }
                GaveUp(why + ", not among " + ports.Count + " open ports nor " + usual.Count + " usual ports");
            }
            catch (Exception ex) { GaveUp(ex.Message); }
            finally { Volatile.Write(ref checking, 0); }
        }

        private static void Found(int p, string found, DateTime t0)
        {
            if (Volatile.Read(ref fixedPort)) return;           // chosen in Settings meanwhile: that one stays
            if (p != Volatile.Read(ref port) || found != null)
                Log?.Invoke("Vetro on port " + p + " (" + (found ?? "checked") + ", " + (int)(DateTime.UtcNow - t0).TotalMilliseconds + " ms)");
            Volatile.Write(ref port, p);
            Volatile.Write(ref checkedOk, true);
            if (found != null) how = found;
            lastProblem = "";
            if (p == saved) return;
            saved = p;
            Write(p, false);
        }

        /// <summary>The usual port leaves no file behind, unless it was chosen.</summary>
        private static void Write(int p, bool chosen)
        {
            try
            {
                string file = FilePath();
                if (p == Default && !chosen) { if (File.Exists(file)) File.Delete(file); }
                else File.WriteAllText(file, p + (chosen ? " fixed" : ""));
                Interlocked.Exchange(ref fileTicks, File.Exists(file) ? File.GetLastWriteTimeUtc(file).Ticks : 0);
            }
            catch (Exception) { }
        }

        private static void GaveUp(string why)
        {
            // (1.3.16) where another web server answered: the next report says whether Vetro's port was among them (#75)
            lock (others) if (others.Count > 0) why += " (a web server, not Vetro, on " + string.Join(", ", others.Take(6)) + ")";
            Interlocked.Exchange(ref nextCheckTicks, (DateTime.UtcNow + RetryAfter).Ticks);
            if (why == lastProblem) return;
            lastProblem = why;
            Log?.Invoke("Vetro's port: " + why);
        }

        private static string FilePath()
        {
            try { return Path.Combine(Tizen.Applications.Application.Current.DirectoryInfo.Data, FileName); }
            catch (Exception) { return "/opt/usr/home/owner/apps_rw/APLauncher/data/" + FileName; }
        }

        private static bool Valid(int p) { return p >= 1024 && p <= 65535 && !NotVetro.Contains(p); }

        /// <summary>"8100", or "8000 fixed" for a port chosen in Settings.</summary>
        private static int Remembered(out bool isFixed)
        {
            isFixed = false;
            try
            {
                int p;
                string file = FilePath();
                if (!File.Exists(file)) return 0;
                string[] words = File.ReadAllText(file).Split(new[] { ' ', '\n', '\r', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                if (words.Length > 0 && int.TryParse(words[0], out p) && Valid(p))
                {
                    isFixed = words.Length > 1 && words[1] == "fixed";
                    return p;
                }
            }
            catch (Exception) { }
            return 0;
        }

        /// <summary>The ports open on the screen (LISTEN in /proc/net/tcp and tcp6), smallest first.</summary>
        private static List<int> ListeningPorts()
        {
            var ports = new SortedSet<int>();
            foreach (string file in new[] { "/proc/net/tcp", "/proc/net/tcp6" })
            {
                string[] lines;
                try { lines = File.ReadAllLines(file); }
                catch (Exception) { continue; }
                for (int i = 1; i < lines.Length; i++)
                {
                    string[] f = lines[i].Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                    if (f.Length < 4 || f[3] != "0A") continue;
                    int colon = f[1].LastIndexOf(':');
                    int p;
                    if (colon < 0 || !int.TryParse(f[1].Substring(colon + 1), System.Globalization.NumberStyles.HexNumber, null, out p)) continue;
                    if (Valid(p)) ports.Add(p);
                }
            }
            return ports.ToList();
        }

        /// <summary>Vetro's /status: its build ("app") or its root agent ("agent"), as APL Launcher Setup reads it
        /// (installer/Vetro.cs). (1.3.16) "app" without a version counts too: Setup found Vetro on 8000 where the
        /// bridge did not (#75). With pairing on, Vetro answers 401 and says so.</summary>
        private static bool IsVetro(string head, string body)
        {
            if (head.StartsWith("HTTP/1.1 401", StringComparison.Ordinal) || head.StartsWith("HTTP/1.0 401", StringComparison.Ordinal))
                return body.IndexOf("vetro", StringComparison.OrdinalIgnoreCase) >= 0 || body.IndexOf("pair", StringComparison.OrdinalIgnoreCase) >= 0;
            try
            {
                using (JsonDocument doc = JsonDocument.Parse(body))
                {
                    JsonElement root = doc.RootElement, app, agent;
                    if (root.ValueKind != JsonValueKind.Object) return false;
                    if (root.TryGetProperty("app", out app) && app.ValueKind == JsonValueKind.Object) return true;
                    return root.TryGetProperty("agent", out agent) && agent.ValueKind == JsonValueKind.Object;
                }
            }
            catch (Exception) { return false; }
        }

        /// <summary>GET /status on one address and port. The token closes the socket, which ends a slow attempt on every runtime.</summary>
        private static async Task<Kind> Probe(string host, int p)
        {
            using (var client = new TcpClient(host.Contains(':') ? AddressFamily.InterNetworkV6 : AddressFamily.InterNetwork))
            {
                try
                {
                    using (var connect = new CancellationTokenSource(ProbeConnect))
                    using (connect.Token.Register(() => client.Dispose()))
                    {
                        try { await client.ConnectAsync(host, p); }
                        catch (Exception) when (connect.IsCancellationRequested) { return Kind.Blocked; }
                    }
                }
                catch (SocketException ex) when (ex.SocketErrorCode == SocketError.ConnectionRefused) { return Kind.Refused; }
                catch (Exception) { return Kind.Blocked; }
                try
                {
                    using (var answer = new CancellationTokenSource(ProbeAnswer))
                    using (answer.Token.Register(() => client.Dispose()))
                    {
                        NetworkStream stream = client.GetStream();
                        byte[] head = Encoding.ASCII.GetBytes("GET /status HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
                        await stream.WriteAsync(head, 0, head.Length);
                        var all = new MemoryStream();
                        byte[] buffer = new byte[8192];
                        int read;
                        while ((read = await stream.ReadAsync(buffer, 0, buffer.Length)) > 0)
                        {
                            all.Write(buffer, 0, read);
                            if (all.Length > 262144) return Kind.Other;
                        }
                        string text = Encoding.UTF8.GetString(all.ToArray());
                        int split = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                        if (split >= 0 && IsVetro(text.Substring(0, split), text.Substring(split + 4))) return Kind.Vetro;
                        if (text.StartsWith("HTTP/", StringComparison.Ordinal)) lock (others) if (others.Count < 12 && !others.Contains(p)) others.Add(p);
                        return Kind.Other;
                    }
                }
                catch (Exception) { return Kind.Other; }
            }
        }
    }
}
