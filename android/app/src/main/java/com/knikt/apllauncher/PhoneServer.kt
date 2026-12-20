package com.knikt.apllauncher

import android.util.Log
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import org.json.JSONArray
import org.json.JSONObject

/*
 * From Your Phone (1.3.16, #85, #71).
 *
 * A page for the phone, open only while the launcher shows its code (Settings › General & Privacy › From Your
 * Phone), 15 minutes at most: Home Assistant's address and token, the API keys, a copy of the settings. The
 * launcher gives the page (js/phone.js) and a random code; the phone opens http://<device>:8773/<code> and posts
 * what was typed to /<code>/send, read by the launcher with phonePoll(). Nothing else is served, and nothing
 * without the code. Same as launcher/bridge/service.js, overlay/bridge/Program.cs and webos/service/phone.js.
 */
object PhoneServer {
    private const val TAG = "APLLauncher"
    private const val PORT = 8773
    private const val MAX = 1048576
    private const val INBOX = 20
    private val TARGET = Regex("^/([a-z0-9]{8,32})(/send)?/?$")

    private var server: ServerSocket? = null
    private var code = ""
    private var page = ""
    private var inbox = ArrayList<String>()
    private var until = 0L

    /** Opens the page's server with this code: { port, ips }, port 0 when it could not open. */
    @Synchronized fun start(newCode: String, minutes: Int): String {
        stop()
        if (!Regex("^[a-z0-9]{8,32}$").matches(newCode)) return JSONObject().put("port", 0).toString()
        for (port in intArrayOf(PORT, 0)) {          // 8773 taken: any free port
            try {
                val s = ServerSocket()
                s.reuseAddress = true
                s.bind(InetSocketAddress(port))
                server = s
                code = newCode
                until = System.currentTimeMillis() + minutes.coerceIn(1, 30) * 60000L
                Thread({ accept(s) }, "phone-page").apply { isDaemon = true; start() }
                Log.i(TAG, "phone page on port ${s.localPort}")
                return JSONObject().put("port", s.localPort).put("ips", JSONArray(addresses())).toString()
            } catch (e: Exception) {
                Log.w(TAG, "phone page on port $port: " + e.message)
            }
        }
        return JSONObject().put("port", 0).toString()
    }

    @Synchronized fun setPage(html: String) { page = html }

    /** What the phone sent since the last call: { open, msgs: [JSON text, ...] }. */
    @Synchronized fun poll(): String {
        if (server != null && System.currentTimeMillis() > until) stop()
        val msgs = inbox
        inbox = ArrayList()
        return JSONObject().put("open", server != null).put("msgs", JSONArray(msgs)).toString()
    }

    @Synchronized fun stop() {
        try { server?.close() } catch (e: Exception) {}
        server = null
        code = ""; page = ""
        inbox = ArrayList()
    }

    /** The device's IPv4 addresses on the network (Wi-Fi, Ethernet). */
    private fun addresses(): List<String> = try {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }
            .filterIsInstance<Inet4Address>()
            .map { it.hostAddress ?: "" }
            .filter { it.isNotEmpty() }
    } catch (e: Exception) { emptyList() }

    private fun accept(s: ServerSocket) {
        while (true) {
            val c = try { s.accept() } catch (e: Exception) { return }
            Thread({ serve(c) }, "phone-request").apply { isDaemon = true; start() }
        }
    }

    private fun serve(sock: Socket) {
        sock.use {
            try {
                it.soTimeout = 20000               // a phone that stops halfway does not keep the connection
                val input = BufferedInputStream(it.getInputStream())
                val lines = readHead(input) ?: return
                val first = lines[0].split(" ")
                val method = first.getOrElse(0) { "" }
                val target = first.getOrElse(1) { "" }.substringBefore('?')
                val m = TARGET.matchEntire(target)
                val out = it.getOutputStream()
                fun answer(status: Int, type: String, body: String) {
                    val bytes = body.toByteArray(Charsets.UTF_8)
                    val reason = when (status) { 200 -> "OK"; 404 -> "Not Found"; 405 -> "Method Not Allowed"; 413 -> "Payload Too Large"; 429 -> "Too Many Requests"; else -> "Bad Request" }
                    out.write(("HTTP/1.1 $status $reason\r\nContent-Type: $type\r\nContent-Length: ${bytes.size}\r\nCache-Control: no-store\r\n" +
                               "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n").toByteArray())
                    out.write(bytes)
                    out.flush()
                }
                val now = synchronized(this) { code }
                if (m == null || now.isEmpty() || m.groupValues[1] != now) { answer(404, "text/plain", "Not found"); return }
                if (m.groupValues[2].isEmpty()) {
                    if (method != "GET") { answer(405, "text/plain", "Not allowed"); return }
                    val html = synchronized(this) { page }
                    answer(200, "text/html; charset=utf-8", if (html.isNotEmpty()) html else "<!DOCTYPE html><meta http-equiv=\"refresh\" content=\"2\">")
                    return
                }
                if (method != "POST") { answer(405, "text/plain", "Not allowed"); return }
                val length = lines.drop(1).firstOrNull { l -> l.startsWith("Content-Length:", ignoreCase = true) }
                    ?.substring(15)?.trim()?.toIntOrNull() ?: -1
                if (length < 0 || length > MAX) { answer(413, "application/json", "{\"ok\":false}"); return }
                val buf = ByteArray(length)
                var got = 0
                while (got < length) {
                    val r = input.read(buf, got, length - got)
                    if (r <= 0) return
                    got += r
                }
                val text = String(buf, Charsets.UTF_8)
                try { if (text.trimStart().startsWith("[")) JSONArray(text) else JSONObject(text) } catch (e: Exception) { answer(400, "application/json", "{\"ok\":false}"); return }
                val kept = synchronized(this) {
                    if (code == now && inbox.size < INBOX) { inbox.add(text); true } else false
                }
                answer(if (kept) 200 else 429, "application/json", if (kept) "{\"ok\":true}" else "{\"ok\":false}")
            } catch (e: Exception) { }
        }
    }

    /** The request's head, line by line; null when it never ends (16 KB at most). */
    private fun readHead(input: InputStream): List<String>? {
        val buf = ByteArrayOutputStream()
        var last = 0
        while (buf.size() < 16384) {
            val b = input.read()
            if (b < 0) return null
            buf.write(b)
            last = (last shl 8) or b
            if (last == 0x0d0a0d0a) return String(buf.toByteArray(), Charsets.ISO_8859_1).trimEnd().split("\r\n")
        }
        return null
    }
}
