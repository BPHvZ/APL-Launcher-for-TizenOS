package com.knikt.apllauncher

import android.util.Log
import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.security.KeyStore
import java.security.cert.CertificateFactory
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory

/*
 * Apple's Aerial videos (#72, #77), relayed on this device only (127.0.0.1).
 *
 * Apple's server (sylvan.apple.com) only answers over https since December 2026: its http address now
 * redirects there. Its certificate comes from Apple's own authority (Apple Root CA), which most devices
 * don't know. Fetched here over https with that root certificate checked: the official one
 * (apple.com/appleca, SHA-256 B0:B1:73:0E:CB:C7:FF:45:05:14:2C:49:F1:29:5E:6E:DA:6B:CA:ED:7E:2C:68:C5:BE:91:B5:A1:10:01:F0:24),
 * with the host name checked too. The player's range requests are passed on. Only Apple's Aerial videos go
 * through. Same as launcher/bridge/service.js, webos/service/aerial.js and overlay/bridge/Program.cs.
 */
object AerialRelay {
    const val PORT = 8771
    private const val TAG = "APLLauncher"
    private val PATH = Regex("^/aerial/((?:Aerials/2x/)?Videos/[A-Za-z0-9_.-]+\\.mov)$")
    private var server: ServerSocket? = null

    private const val APPLE_ROOT_CA = "-----BEGIN CERTIFICATE-----\n" +
        "MIIEuzCCA6OgAwIBAgIBAjANBgkqhkiG9w0BAQUFADBiMQswCQYDVQQGEwJVUzET\n" +
        "MBEGA1UEChMKQXBwbGUgSW5jLjEmMCQGA1UECxMdQXBwbGUgQ2VydGlmaWNhdGlv\n" +
        "biBBdXRob3JpdHkxFjAUBgNVBAMTDUFwcGxlIFJvb3QgQ0EwHhcNMDYwNDI1MjE0\n" +
        "MDM2WhcNMzUwMjA5MjE0MDM2WjBiMQswCQYDVQQGEwJVUzETMBEGA1UEChMKQXBw\n" +
        "bGUgSW5jLjEmMCQGA1UECxMdQXBwbGUgQ2VydGlmaWNhdGlvbiBBdXRob3JpdHkx\n" +
        "FjAUBgNVBAMTDUFwcGxlIFJvb3QgQ0EwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAw\n" +
        "ggEKAoIBAQDkkakJH5HbHkdQ6wXtXnmELes2oldMVeyLGYne+Uts9QerIjAC6Bg+\n" +
        "+FAJ039BqJj50cpmnCRrEdCju+QbKsMflZ56DKRHi1vUFjczy8QPTc4UadHJGXL1\n" +
        "XQ7Vf1+b8iUDulWPTV0N8WQ1IxVLFVkds5T39pyez1C6wVhQZ48ItCD3y6wsIG9w\n" +
        "tj8BMIy3Q88PnT3zK0koGsj+zrW5DtleHNbLPbU6rfQPDgCSC7EhFi501TwN22IW\n" +
        "q6NxkkdTVcGvL0Gz+PvjcM3mo0xFfh9Ma1CWQYnEdGILEINBhzOKgbEwWOxaBDKM\n" +
        "aLOPHd5lc/9nXmW8Sdh2nzMUZaF3lMktAgMBAAGjggF6MIIBdjAOBgNVHQ8BAf8E\n" +
        "BAMCAQYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUK9BpR5R2Cf70a40uQKb3\n" +
        "R01/CF4wHwYDVR0jBBgwFoAUK9BpR5R2Cf70a40uQKb3R01/CF4wggERBgNVHSAE\n" +
        "ggEIMIIBBDCCAQAGCSqGSIb3Y2QFATCB8jAqBggrBgEFBQcCARYeaHR0cHM6Ly93\n" +
        "d3cuYXBwbGUuY29tL2FwcGxlY2EvMIHDBggrBgEFBQcCAjCBthqBs1JlbGlhbmNl\n" +
        "IG9uIHRoaXMgY2VydGlmaWNhdGUgYnkgYW55IHBhcnR5IGFzc3VtZXMgYWNjZXB0\n" +
        "YW5jZSBvZiB0aGUgdGhlbiBhcHBsaWNhYmxlIHN0YW5kYXJkIHRlcm1zIGFuZCBj\n" +
        "b25kaXRpb25zIG9mIHVzZSwgY2VydGlmaWNhdGUgcG9saWN5IGFuZCBjZXJ0aWZp\n" +
        "Y2F0aW9uIHByYWN0aWNlIHN0YXRlbWVudHMuMA0GCSqGSIb3DQEBBQUAA4IBAQBc\n" +
        "NplMLXi37Yyb3PN3m/J20ncwT8EfhYOFG5k9RzfyqZtAjizUsZAS2L70c5vu0mQP\n" +
        "y3lPNNiiPvl4/2vIB+x9OYOLUyDTOMSxv5pPCmv/K/xZpwUJfBdAVhEedNO3iyM7\n" +
        "R6PVbyTi69G3cN8PReEnyvFteO3ntRcXqNx+IjXKJdXZD9Zr1KIkIxH3oayPc4Fg\n" +
        "xhtbCS+SsvhESPBgOJ4V9T0mZyCKM2r3DYLP3uujL/lTaltkwGMzd/c6ByxW69oP\n" +
        "IQ7aunMZT7XZNn/Bh1XZp5m5MkL72NVxnn6hUrcbvZNCJBIqxw8dtk2cXmPIS4AX\n" +
        "UKqK1drk/NAJBzewdXUh\n" +
        "-----END CERTIFICATE-----\n"

    /** Connections to Apple that trust Apple's root, and only it. */
    private val appleSsl: SSLSocketFactory by lazy {
        val cert = CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(APPLE_ROOT_CA.toByteArray()))
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null, null); setCertificateEntry("apple-root", cert) }
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        SSLContext.getInstance("TLS").apply { init(null, tmf.trustManagers, null) }.socketFactory
    }

    /** Opens the port the first time the page asks (Bridge.aerialRelay): the port it listens on, 0 when it can't.
     *  (1.3.16) Another app holding 8771 no longer leaves the videos to the WebView: any free port then (#87). */
    @Synchronized fun start(): Int {
        server?.let { return it.localPort }
        for (port in intArrayOf(PORT, 0)) {
            try {
                val s = ServerSocket()
                s.reuseAddress = true
                s.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port))
                server = s
                Thread({ accept(s) }, "aerial-relay").apply { isDaemon = true; start() }
                Log.i(TAG, "aerial relay on 127.0.0.1:${s.localPort}")
                return s.localPort
            } catch (e: Exception) {
                Log.w(TAG, "aerial relay on port $port: " + e.message)
            }
        }
        return 0
    }
    private var failures = 0

    private fun accept(s: ServerSocket) {
        while (true) {
            val c = try { s.accept() } catch (e: Exception) { return }
            Thread({ serve(c) }, "aerial-video").apply { isDaemon = true; start() }
        }
    }

    /** One request from the page's player: Apple's answer passed on as it comes, then the connection closed. */
    private fun serve(sock: Socket) {
        sock.use {
            try {
                val input = BufferedInputStream(it.getInputStream())
                val lines = readHead(input) ?: return
                val first = lines[0].split(" ")
                val method = first.getOrElse(0) { "" }
                val target = first.getOrElse(1) { "" }.substringBefore('?')
                val m = PATH.matchEntire(target)
                val out = it.getOutputStream()
                if ((method != "GET" && method != "HEAD") || m == null) {
                    out.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    return
                }
                val range = lines.drop(1).firstOrNull { l -> l.startsWith("Range:", ignoreCase = true) }?.substring(6)?.trim()
                val conn = (URL("https://sylvan.apple.com/" + m.groupValues[1]).openConnection() as HttpsURLConnection).apply {
                    sslSocketFactory = appleSsl
                    instanceFollowRedirects = false
                    requestMethod = method
                    connectTimeout = 10000
                    readTimeout = 30000
                    if (!range.isNullOrEmpty()) setRequestProperty("Range", range)
                }
                try {
                    val code = conn.responseCode
                    val h = StringBuilder("HTTP/1.1 ").append(code).append(' ').append(conn.responseMessage ?: "OK").append("\r\n")
                    conn.contentType?.let { t -> h.append("Content-Type: ").append(t).append("\r\n") }
                    conn.getHeaderField("Content-Length")?.let { v -> h.append("Content-Length: ").append(v).append("\r\n") }
                    conn.getHeaderField("Content-Range")?.let { v -> h.append("Content-Range: ").append(v).append("\r\n") }
                    h.append("Accept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n")
                    out.write(h.toString().toByteArray())
                    if (method == "GET") {
                        val body: InputStream = if (code >= 400) (conn.errorStream ?: return) else conn.inputStream
                        body.use { b -> b.copyTo(out, 64 * 1024) }
                    }
                    out.flush()
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                // the player let go (a seek, another video), or Apple did; (1.3.16) the first ones in the log, for
                // a report (an Apple certificate refused, no network)
                if (e !is java.net.SocketException && failures < 5) { failures++; Log.w(TAG, "aerial relay: " + e) }
            }
        }
    }

    private fun readHead(input: InputStream): List<String>? {
        val buf = StringBuilder()
        while (buf.length < 8192) {
            val c = input.read()
            if (c < 0) return null
            buf.append(c.toChar())
            if (buf.endsWith("\r\n\r\n")) return buf.substring(0, buf.length - 4).split("\r\n")
        }
        return null
    }
}
