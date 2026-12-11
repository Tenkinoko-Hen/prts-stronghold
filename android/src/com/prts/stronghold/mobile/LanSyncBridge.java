package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.NoRouteToHostException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

final class LanSyncBridge {
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final int SOCKET_TIMEOUT_MS = 2200;
    private static final Object LOCK = new Object();

    private static volatile boolean active = false;
    private static volatile int generation = 0;
    private static String status = "idle";
    private static String host = "";
    private static int port = 39527;
    private static String error = "";
    private static long lastSyncAt = 0L;
    private static String peerProduct = "";
    private static String latestPayloadJson = "null";

    private final Context context;

    LanSyncBridge(Context context) {
        this.context = context.getApplicationContext();
        synchronized (LOCK) {
            if (host.isEmpty()) {
                SharedPreferences prefs = prefs(this.context);
                host = prefs.getString("host", "");
                port = prefs.getInt("port", 39527);
            }
        }
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("lan-sync", Context.MODE_PRIVATE);
    }

    static boolean isPrivateLanIpv4(String rawIp) {
        if (rawIp == null) return false;
        String ip = rawIp.trim();
        if ("127.0.0.1".equals(ip)) return true;
        String[] parts = ip.split("\\.");
        if (parts.length != 4) return false;
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            String part = parts[i];
            if (part.isEmpty() || part.length() > 3) return false;
            for (int j = 0; j < part.length(); j++) {
                char ch = part.charAt(j);
                if (ch < '0' || ch > '9') return false;
            }
            int val = Integer.parseInt(part);
            if (val < 0 || val > 255) return false;
            octets[i] = val;
        }
        if (octets[0] == 10) return true;
        if (octets[0] == 192 && octets[1] == 168) return true;
        if (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31) return true;
        return octets[0] == 100 && octets[1] >= 64 && octets[1] <= 127;
    }

    static int[] parseHostPort(String rawHostPort, String[] outHost) {
        if (rawHostPort == null) return null;
        String trimmed = rawHostPort.trim();
        if (trimmed.startsWith("http://")) trimmed = trimmed.substring(7);
        int slash = trimmed.indexOf('/');
        if (slash >= 0) trimmed = trimmed.substring(0, slash);
        int colon = trimmed.lastIndexOf(':');
        String parsedHost = colon > 0 ? trimmed.substring(0, colon).trim() : trimmed;
        int parsedPort = 39527;
        if (colon > 0 && colon + 1 < trimmed.length()) {
            try {
                parsedPort = Integer.parseInt(trimmed.substring(colon + 1).trim());
            } catch (NumberFormatException e) {
                return null;
            }
        }
        if (parsedPort < 1024 || parsedPort > 65535 || !isPrivateLanIpv4(parsedHost)) {
            return null;
        }
        outHost[0] = parsedHost;
        return new int[]{parsedPort};
    }

    static String extractHttpBody(byte[] raw, int length) {
        if (raw == null || length <= 0) return null;
        int headerEnd = -1;
        for (int i = 0; i + 3 < length; i++) {
            if (raw[i] == '\r' && raw[i + 1] == '\n' && raw[i + 2] == '\r' && raw[i + 3] == '\n') {
                headerEnd = i + 4;
                break;
            }
        }
        if (headerEnd < 0 || headerEnd > length) return null;
        String head = new String(raw, 0, headerEnd, StandardCharsets.US_ASCII);
        if (!head.startsWith("HTTP/1.1 200") && !head.startsWith("HTTP/1.0 200")) {
            String bodyErr = new String(raw, headerEnd, length - headerEnd, StandardCharsets.UTF_8).trim();
            return bodyErr.isEmpty() ? null : bodyErr;
        }
        return new String(raw, headerEnd, length - headerEnd, StandardCharsets.UTF_8);
    }

    private static String fetchOverLanSocket(String targetHost, int targetPort, String pathAndQuery) throws Exception {
        Socket socket = new Socket();
        try {
            socket.connect(new InetSocketAddress(targetHost, targetPort), SOCKET_TIMEOUT_MS);
            socket.setSoTimeout(SOCKET_TIMEOUT_MS);
            String req = "GET " + pathAndQuery + " HTTP/1.1\r\n"
                + "Host: " + targetHost + ":" + targetPort + "\r\n"
                + "Accept: application/json\r\n"
                + "Connection: close\r\n\r\n";
            OutputStream out = socket.getOutputStream();
            out.write(req.getBytes(StandardCharsets.US_ASCII));
            out.flush();

            InputStream in = socket.getInputStream();
            ByteArrayOutputStream buffer = new ByteArrayOutputStream(4096);
            byte[] chunk = new byte[4096];
            int n;
            while ((n = in.read(chunk)) != -1) {
                if (buffer.size() + n > MAX_RESPONSE_BYTES) {
                    throw new IllegalStateException("局域网响应超出安全体积上限");
                }
                buffer.write(chunk, 0, n);
            }
            byte[] bytes = buffer.toByteArray();
            return extractHttpBody(bytes, bytes.length);
        } finally {
            try { socket.close(); } catch (Exception ignored) {}
        }
    }

    @JavascriptInterface
    public String getState() {
        synchronized (LOCK) {
            try {
                JSONObject obj = new JSONObject();
                obj.put("active", active);
                obj.put("status", status);
                obj.put("host", host);
                obj.put("port", port);
                obj.put("error", error);
                obj.put("lastSyncAt", lastSyncAt);
                obj.put("peerProduct", peerProduct);
                if (!"null".equals(latestPayloadJson)) {
                    obj.put("payload", new JSONObject(latestPayloadJson));
                } else {
                    obj.put("payload", JSONObject.NULL);
                }
                return obj.toString();
            } catch (Exception e) {
                return "{\"active\":false,\"status\":\"error\",\"error\":\"状态序列化失败\"}";
            }
        }
    }

    @JavascriptInterface
    public boolean connect(String rawHostPort, String rawPin) {
        String pin = rawPin == null ? "" : rawPin.trim();
        if (pin.length() != 4) {
            synchronized (LOCK) {
                status = "error";
                error = "请输入电脑端显示的 4 位数字配对码";
            }
            return false;
        }
        for (int i = 0; i < 4; i++) {
            char c = pin.charAt(i);
            if (c < '0' || c > '9') {
                synchronized (LOCK) {
                    status = "error";
                    error = "配对码必须为 4 位纯数字";
                }
                return false;
            }
        }
        String[] parsedHost = new String[1];
        int[] parsedPort = parseHostPort(rawHostPort, parsedHost);
        if (parsedPort == null) {
            synchronized (LOCK) {
                status = "error";
                error = "仅允许连接同一局域网私有 IPv4 地址（如 192.168.x.x:39527）";
            }
            return false;
        }

        final String targetHost = parsedHost[0];
        final int targetPort = parsedPort[0];
        final int runGen;
        synchronized (LOCK) {
            generation += 1;
            runGen = generation;
            active = true;
            status = "connecting";
            host = targetHost;
            port = targetPort;
            error = "";
            prefs(context).edit().putString("host", targetHost).putInt("port", targetPort).apply();
        }

        Thread worker = new Thread(new Runnable() {
            @Override
            public void run() {
                pollLoop(runGen, targetHost, targetPort, pin);
            }
        }, "PRTS-LanSync");
        worker.setDaemon(true);
        worker.start();
        return true;
    }

    static void disconnectStatic() {
        synchronized (LOCK) {
            generation += 1;
            active = false;
            status = "idle";
            error = "";
            latestPayloadJson = "null";
        }
    }

    @JavascriptInterface
    public void disconnect() {
        disconnectStatic();
    }

    static String classifyLanError(Throwable ex) {
        if (ex == null) return "连接副屏主机失败，请确认同一 Wi-Fi 且主机端已开启广播";
        if (ex instanceof ConnectException) {
            return "连接被拒绝：请确认主机端已开启无线副屏广播，并放行电脑防火墙端口";
        }
        if (ex instanceof NoRouteToHostException) {
            return "无法访问该局域网地址：请确认手机已连接同一 Wi-Fi 或个人热点（勿使用纯流量）";
        }
        if (ex instanceof SocketTimeoutException) {
            return "连接超时：请确认双端在同一 Wi-Fi / 热点下、未开启路由器 AP 隔离且关闭梯子";
        }
        String msg = ex.getMessage();
        if (msg != null) {
            String lower = msg.toLowerCase(java.util.Locale.ROOT);
            if (lower.contains("enetunreach") || lower.contains("network is unreachable") || lower.contains("ehostunreach")) {
                return "当前未连接可用局域网：请开启 Wi-Fi 或个人热点后重试";
            }
            if (lower.contains("econnrefused") || lower.contains("connection refused")) {
                return "连接被拒绝：请确认主机端已开启无线副屏广播，并放行电脑防火墙端口";
            }
        }
        return "连接副屏主机失败，请确认同一 Wi-Fi 且配对地址与端口正确";
    }

    private static void pollLoop(int runGen, String targetHost, int targetPort, String pin) {
        int consecutiveErrors = 0;
        boolean everConnected = false;
        while (true) {
            synchronized (LOCK) {
                if (!active || generation != runGen) return;
            }
            try {
                String body = fetchOverLanSocket(targetHost, targetPort, "/api/v1/state?pin=" + pin);
                if (body == null) {
                    throw new IllegalStateException("未收到有效战报响应");
                }
                JSONObject json = new JSONObject(body);
                if (!json.optBoolean("ok", false)) {
                    String msg = json.optString("error", "配对校验失败");
                    synchronized (LOCK) {
                        if (generation != runGen) return;
                        active = false;
                        status = "error";
                        error = msg;
                    }
                    return;
                }
                consecutiveErrors = 0;
                everConnected = true;
                long now = System.currentTimeMillis();
                String prodName = json.optString("productName", "PC");
                synchronized (LOCK) {
                    if (generation != runGen) return;
                    status = "connected";
                    error = "";
                    lastSyncAt = now;
                    peerProduct = prodName;
                    latestPayloadJson = json.toString();
                }
                pushOverlayHint(json);
            } catch (Exception ex) {
                consecutiveErrors += 1;
                String diagnosed = classifyLanError(ex);
                boolean fastFail = (ex instanceof ConnectException || ex instanceof NoRouteToHostException
                    || diagnosed.contains("未连接可用局域网") || diagnosed.contains("连接被拒绝"));
                synchronized (LOCK) {
                    if (generation != runGen) return;
                    if (!everConnected) {
                        int limit = fastFail ? 2 : 4;
                        if (consecutiveErrors >= limit) {
                            active = false;
                            status = "error";
                            error = diagnosed;
                            return;
                        }
                        status = "connecting";
                        error = "正在连接主机…（" + consecutiveErrors + "/" + limit + "）";
                    } else {
                        // 已成功配对进入副屏后遇到网络波动：保留副屏并持续退避自动重连，不强制踢回主页
                        status = "reconnecting";
                        error = "网络波动，正在自动重连主机… " + diagnosed;
                    }
                }
            }
            long sleepMs = consecutiveErrors <= 0 ? 1000L : Math.min(3500L, 1000L + consecutiveErrors * 500L);
            try {
                Thread.sleep(sleepMs);
            } catch (InterruptedException interrupted) {
                return;
            }
        }
    }

    private static void pushOverlayHint(JSONObject stateJson) {
        try {
            JSONObject report = stateJson.optJSONObject("report");
            JSONObject guide = stateJson.optJSONObject("guide");
            int round = 0;
            if (report != null) {
                JSONObject capture = report.optJSONObject("capture");
                if (capture != null) round = capture.optInt("round", 0);
            }
            if (round <= 0 && guide != null) {
                round = guide.optInt("currentRound", 0);
            }
            String headline = guide != null ? guide.optString("compTitle", "") : "";
            String detail = guide != null ? guide.optString("paceTip", "") : "";
            if (report != null) {
                JSONObject tele = report.optJSONObject("telemetry");
                if (tele != null) {
                    JSONArray ops = tele.optJSONArray("operators");
                    if (ops != null && ops.length() > 0) {
                        StringBuilder sb = new StringBuilder();
                        int limit = Math.min(3, ops.length());
                        for (int i = 0; i < limit; i++) {
                            JSONObject op = ops.getJSONObject(i);
                            if (i > 0) sb.append(" · ");
                            sb.append(op.optString("name", "干员"));
                            if (!op.isNull("active_dps")) {
                                sb.append(" ").append(Math.round(op.optDouble("active_dps", 0))).append("/s");
                            } else {
                                sb.append(" ").append(Math.round(op.optDouble("total_damage", 0)));
                            }
                        }
                        detail = sb.toString();
                        if (headline.isEmpty()) headline = "PC 实时算力同步";
                    }
                }
            }
            if (round > 0 || !detail.isEmpty()) {
                OverlayService.updateStripFromBridge(round, headline, detail);
            }
        } catch (Exception ignored) {}
    }
}
