using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace APL.Setup
{
    internal sealed class VetroInfo
    {
        public string Ip;
        public string Version;
        public string Model;
        /// <summary>False when /status says Vetro's root agent is not connected yet (the scripts need it).</summary>
        public bool AgentReady = true;
        /// <summary>The port Vetro answered on: 8099, or the one it was built with.</summary>
        public int Port = Vetro.DefaultPort;
        /// <summary>Vetro 0.5 and later: it answers 401 until this PC is paired with the code it shows on the screen (#75).</summary>
        public bool NeedsPairing;
    }

    /// <summary>
    /// The only network traffic of the app itself: GET http://&lt;ip&gt;:8099/status (or Vetro's other port).
    /// No proxy (a corporate proxy cannot reach the screen and must not see local addresses).
    /// </summary>
    internal static class Vetro
    {
        internal const int DefaultPort = 8099;
        /// <summary>
        /// Also asked on the chosen address: Vetro can be built with another port (VETRO_PORT=… node build.cjs), which some
        /// people do because another app holds 8099 (tizen-youtube; Reddit, 1.0.22). On the screen, the launcher and
        /// APL Overlay look through every open port (overlay/VetroPort.cs).
        /// </summary>
        private static readonly int[] UsualPorts = { 8098, 8100, 8097, 9000, 9099, 8090, 8088, 8080, 8888, 9090, 8199, 18099,
                                                     8000, 8008, 8081, 8800, 8899, 9001, 9098, 10099 };   // 8000: #75
        private static int port = DefaultPort;
        internal static int Port { get { return port; } }
        /// <summary>(1.3.16) A port typed in Setup when the search did not find Vetro (#75), asked first; 0 when none.</summary>
        internal static int TypedPort;
        internal static bool ValidPort(int p) { return p >= 1024 && p <= 65535 && p != 8001 && p != 8002; }

        /// <summary>The chosen screen's Vetro port, for the links and the scripts, which read it from APL_VETRO_PORT
        /// (lib.ps1, Get-VetroPort); the consoles started from Tools inherit it too.</summary>
        internal static void UsePort(int p)
        {
            port = p;
            Environment.SetEnvironmentVariable("APL_VETRO_PORT", p == DefaultPort ? null : p.ToString());
        }
        private static readonly HttpClient Http = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
        {
            Timeout = Timeout.InfiniteTimeSpan   // each call brings its own deadline
        };

        internal static bool IsIPv4(string text)
        {
            if (text == null) return false;
            var m = Regex.Match(text.Trim(), @"^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$");
            if (!m.Success) return false;
            for (int i = 1; i <= 4; i++) if (int.Parse(m.Groups[i].Value) > 255) return false;
            return true;
        }

        internal static string Url(string ip) { return "http://" + ip.Trim() + ":" + Port; }

        // ---------- pairing (Vetro 0.5 and later, #75) ----------
        // With "Require pairing" on, Vetro answers 401 to the network until a device types the 6-digit code it shows on
        // the screen: POST /auth/pair gives an id and shows the code, POST /auth/confirm with that code gives a key, sent
        // after that as "Authorization: Bearer <key>". The keys are kept per screen in %APPDATA%\APL-Launcher\vetro-keys.dat,
        // encrypted for this Windows user (DPAPI), never written to the log. The scripts get the screen's key in
        // APL_VETRO_TOKEN (lib.ps1 sends it to Vetro only).
        private static readonly string KeysFile = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "APL-Launcher", "vetro-keys.dat");
        private static readonly Regex KeyRe = new Regex("^[0-9a-f]{64}$");

        private static Dictionary<string, string> LoadKeys()
        {
            var all = new Dictionary<string, string>();
            try
            {
                if (!File.Exists(KeysFile)) return all;
                string text = Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(KeysFile), null, DataProtectionScope.CurrentUser));
                foreach (string line in text.Split('\n'))
                {
                    string[] w = line.Trim().Split(' ');
                    if (w.Length == 2 && IsIPv4(w[0]) && KeyRe.IsMatch(w[1])) all[w[0]] = w[1];
                }
            }
            catch (Exception ex) { Log.Error("vetro-keys.dat", ex); }
            return all;
        }

        private static void SaveKey(string ip, string key)
        {
            var all = LoadKeys();
            all[ip.Trim()] = key;
            string text = string.Join("\n", all.Select(kv => kv.Key + " " + kv.Value));
            Directory.CreateDirectory(Path.GetDirectoryName(KeysFile));
            File.WriteAllBytes(KeysFile, ProtectedData.Protect(Encoding.UTF8.GetBytes(text), null, DataProtectionScope.CurrentUser));
        }

        /// <summary>This PC's key for that screen's Vetro, null when it was never paired.</summary>
        internal static string Key(string ip)
        {
            string k;
            return ip != null && LoadKeys().TryGetValue(ip.Trim(), out k) ? k : null;
        }

        /// <summary>The chosen screen's key, for the scripts (lib.ps1 sends it to Vetro only).</summary>
        internal static void UseKey(string ip)
        {
            Environment.SetEnvironmentVariable("APL_VETRO_TOKEN", Key(ip));
        }

        /// <summary>Asks Vetro to show a code on the screen: the id to confirm it with. Throws with a message for the user.</summary>
        internal static async Task<string> PairAsync(string ip, int onPort)
        {
            using (var cts = new CancellationTokenSource(15000))
            using (var body = new StringContent("{\"name\":\"APL Launcher Setup\"}", Encoding.UTF8, "application/json"))
            using (var resp = await Http.PostAsync("http://" + ip.Trim() + ":" + onPort + "/auth/pair", body, cts.Token).ConfigureAwait(false))
            {
                string text = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                if ((int)resp.StatusCode == 429) throw new InvalidOperationException(Strings.T("A code is already shown on the screen. Wait two minutes, then try again."));
                if ((int)resp.StatusCode == 409) throw new InvalidOperationException(Strings.T("Vetro already has 20 paired devices. Sign some out in Vetro first."));
                object json;
                string id = resp.IsSuccessStatusCode && Json.TryParse(text, out json) ? Json.Str(json, "id") : null;
                if (string.IsNullOrEmpty(id)) throw new InvalidOperationException(Strings.T("Vetro did not start the pairing ({0}).", (int)resp.StatusCode));
                return id;
            }
        }

        /// <summary>Sends the code the user read on the screen; keeps the key it gives. Throws with a message for the user.</summary>
        internal static async Task ConfirmAsync(string ip, int onPort, string id, string code)
        {
            string payload = "{\"id\":\"" + Regex.Replace(id, "[^A-Za-z0-9_-]", "") + "\",\"code\":\"" + Regex.Replace(code, "[^0-9]", "") + "\"}";
            using (var cts = new CancellationTokenSource(15000))
            using (var body = new StringContent(payload, Encoding.UTF8, "application/json"))
            using (var resp = await Http.PostAsync("http://" + ip.Trim() + ":" + onPort + "/auth/confirm", body, cts.Token).ConfigureAwait(false))
            {
                string text = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                object json;
                string key = resp.IsSuccessStatusCode && Json.TryParse(text, out json) ? Json.Str(json, "token") : null;
                if (key == null || !KeyRe.IsMatch(key)) throw new InvalidOperationException(Strings.T("Wrong or expired code. Ask for a new one."));
                SaveKey(ip, key);
                Log.Info("paired with Vetro on " + ip.Trim() + ":" + onPort);
            }
        }

        /// <summary>Null when nothing answers like Vetro within the deadline. <paramref name="otherPorts"/>: the usual other
        /// ports too, at the same time (8099 wins when it answers).</summary>
        internal static async Task<VetroInfo> StatusAsync(string ip, int timeoutMs, CancellationToken cancel, bool otherPorts = false)
        {
            if (!otherPorts) return await StatusOnAsync(ip, DefaultPort, timeoutMs, cancel).ConfigureAwait(false);
            var ports = (ValidPort(TypedPort) ? new[] { TypedPort, DefaultPort } : new[] { DefaultPort }).Concat(UsualPorts).Distinct().ToArray();
            VetroInfo[] found = await Task.WhenAll(ports.Select(p => StatusOnAsync(ip, p, timeoutMs, cancel))).ConfigureAwait(false);
            return found.FirstOrDefault(f => f != null);
        }

        private static async Task<VetroInfo> StatusOnAsync(string ip, int onPort, int timeoutMs, CancellationToken cancel)
        {
            using (var cts = CancellationTokenSource.CreateLinkedTokenSource(cancel))
            {
                cts.CancelAfter(timeoutMs);
                try
                {
                    var req = new HttpRequestMessage(HttpMethod.Get, "http://" + ip.Trim() + ":" + onPort + "/status");
                    string key = Key(ip);
                    if (key != null) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + key);
                    using (req)
                    using (var resp = await Http.SendAsync(req, HttpCompletionOption.ResponseContentRead, cts.Token).ConfigureAwait(false))
                    {
                        string body = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                        // Vetro 0.5+ with pairing on: 401 until this PC is paired (on another port, only if it says it is Vetro)
                        if (resp.StatusCode == HttpStatusCode.Unauthorized &&
                            (onPort == DefaultPort || body.IndexOf("vetro", StringComparison.OrdinalIgnoreCase) >= 0 || body.IndexOf("pair", StringComparison.OrdinalIgnoreCase) >= 0))
                            return new VetroInfo { Ip = ip.Trim(), Port = onPort, NeedsPairing = true, AgentReady = false };
                        if (resp.StatusCode != HttpStatusCode.OK) return null;
                        object json;
                        if (body.Length > 200000 || !Json.TryParse(body, out json) || !(json is Dictionary<string, object>)) return null;
                        object agent = Json.Get(json, "agent"), app = Json.Get(json, "app");
                        // Another port could be any app's: only Vetro's own fields count there (a port typed in Setup too)
                        if (onPort != DefaultPort && !(agent is Dictionary<string, object>) && !(app is Dictionary<string, object>)) return null;
                        var info = new VetroInfo { Ip = ip.Trim(), Port = onPort, Version = Json.Str(json, "version") ?? Json.Str(app, "version") };
                        if (agent is Dictionary<string, object> && Json.Get(agent, "connected") is bool)
                            info.AgentReady = Json.Bool(agent, "connected");
                        info.Model = Json.Str(json, "model") ?? Json.Str(json, "modelName") ?? Json.Str(json, "deviceName");
                        return info;
                    }
                }
                catch { return null; }
            }
        }

        /// <summary>The /24 networks of this PC's active private IPv4 addresses (Wi-Fi and Ethernet first).</summary>
        internal static List<string> LocalPrefixes()
        {
            var ordered = new List<KeyValuePair<int, string>>();
            try
            {
                foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (nic.OperationalStatus != OperationalStatus.Up) continue;
                    if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback || nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                    var props = nic.GetIPProperties();
                    bool gateway = props.GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any));
                    string desc = (nic.Description + " " + nic.Name).ToLowerInvariant();
                    bool virtualNic = desc.Contains("virtual") || desc.Contains("hyper-v") || desc.Contains("vmware") || desc.Contains("vethernet") || desc.Contains("wsl");
                    foreach (var ua in props.UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        byte[] b = ua.Address.GetAddressBytes();
                        bool isPrivate = b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168);
                        if (!isPrivate) continue;
                        string prefix = b[0] + "." + b[1] + "." + b[2] + ".";
                        int rank = (gateway ? 0 : 2) + (virtualNic ? 1 : 0);
                        if (!ordered.Any(p => p.Value == prefix)) ordered.Add(new KeyValuePair<int, string>(rank, prefix));
                    }
                }
            }
            catch (Exception ex) { Log.Error("network interfaces", ex); }
            return ordered.OrderBy(p => p.Key).Select(p => p.Value).ToList();
        }

        /// <summary>Asks every address of the local /24 networks, 64 at a time, ~600 ms each.</summary>
        internal static async Task<List<VetroInfo>> ScanAsync(IProgress<double> progress, CancellationToken cancel)
        {
            var targets = new List<string>();
            foreach (string prefix in LocalPrefixes().Take(4))
                for (int i = 1; i <= 254; i++) targets.Add(prefix + i);
            var found = new List<VetroInfo>();
            if (targets.Count == 0) return found;
            int done = 0;
            using (var gate = new SemaphoreSlim(64))
            {
                var tasks = targets.Select(async ip =>
                {
                    await gate.WaitAsync(cancel).ConfigureAwait(false);
                    try
                    {
                        var info = await StatusAsync(ip, 600, cancel).ConfigureAwait(false);
                        if (info != null) lock (found) found.Add(info);
                    }
                    finally
                    {
                        gate.Release();
                        int n = Interlocked.Increment(ref done);
                        if (progress != null) progress.Report((double)n / targets.Count);
                    }
                }).ToList();
                try { await Task.WhenAll(tasks).ConfigureAwait(false); }
                catch (OperationCanceledException) { }
            }
            return found.OrderBy(f => f.Ip.Length).ThenBy(f => f.Ip, StringComparer.Ordinal).ToList();
        }
    }
}
