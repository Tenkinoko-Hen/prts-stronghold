package com.prts.stronghold.mobile;

import java.nio.charset.StandardCharsets;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.ServerSocket;
import java.io.InputStream;
import java.util.Scanner;
import org.json.JSONObject;

public final class LanSyncBridgeTest {
    private static int checks;

    private static void check(boolean condition, String label) {
        checks++;
        if (!condition) throw new AssertionError("Failed: " + label);
    }

    private static JSONObject request(int port, String path, String pin, int status) throws Exception {
        URL url = new URL("http://127.0.0.1:" + port + "/api/v1/" + path + "?pin=" + pin);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection(java.net.Proxy.NO_PROXY);
        conn.setConnectTimeout(2500);
        conn.setReadTimeout(2500);
        try {
            check(conn.getResponseCode() == status, path + " HTTP " + status);
            InputStream stream = status == 200 ? conn.getInputStream() : conn.getErrorStream();
            try (Scanner scanner = new Scanner(stream, "UTF-8")) {
                return new JSONObject(scanner.useDelimiter("\\A").next());
            }
        } finally { conn.disconnect(); }
    }

    private static void checkHost() throws Exception {
        for (String ip : LanHostServer.listLocalAddresses()) check(LanSyncBridge.isPrivateLanIpv4(ip), "private interface");
        JSONObject started = new JSONObject(LanHostServer.setListening(true, "fixture", "Fixture"));
        int port = started.getInt("port");
        String pin = started.getString("pin");
        try {
            check(started.getBoolean("enabled") && pin.matches("[1-9][0-9]{3}"), "host started");
            JSONObject pair = request(port, "pair", pin, 200);
            check("fixture".equals(pair.getString("product")) && "android".equals(pair.getString("hostKind")), "pair identity");
            JSONObject idle = request(port, "state", pin, 200);
            check(idle.has("report") && idle.isNull("report") && idle.isNull("mobileCapture"), "idle snapshot");
            LanHostServer.syncGuide("{\"currentRound\":8,\"compTitle\":\"demo\",\"paceTip\":\"推荐 3 本 · 【推导】稳血过渡（推导）(推导) [推导]\"}");
            StrongholdWireDecoder.Event event = new StrongholdWireDecoder.Event("phase");
            event.messageId = 300;
            event.round = 8;
            event.phase = "prep";
            event.selfUid = 2;
            event.players.put(2, "Seat B");
            event.players.put(1, "Seat A");
            event.hpBySeat.put(2, 9);
            event.shopLevelBySeat.put(2, 4);
            event.bannedBonds.add("yanShip");
            event.gameStateBySeat.put(2, 3);
            event.connStateBySeat.put(2, 1);
            event.finishedBySeat.put(2, false);
            event.forceEndTs = 1L << 35;
            event.reminders.put(2, new int[]{8, 7, 1, 1, 0, 1, 2, 3, -2, 12});
            event.skillIdBySeat.put(2, "skill_synthetic");
            event.bannedUnits.put("yanShip", java.util.Arrays.asList(88));
            StrongholdEnemyCatalog.registerOperatorCovenantsForTest(88, "砾", java.util.Collections.emptyList());
            BattleCaptureState.accept(event);
            JSONObject live = request(port, "state", pin, 200);
            JSONObject report = live.getJSONObject("report");
            check(live.getLong("seq") > idle.getLong("seq")
                && live.getJSONObject("guide").getInt("currentRound") == 8
                && "推荐 3 本 · 稳血过渡".equals(live.getJSONObject("guide").getString("paceTip")),
                "guide, cleaned paceTip, and capture updates");
            check(report.getJSONObject("capture").getInt("self") == 2 && live.getJSONObject("mobileCapture").getInt("round") == 8, "capture seat and round");
            JSONObject config = report.getJSONObject("battle_config");
            JSONObject mobile = live.getJSONObject("mobileCapture");
            for (String key : new String[]{"prep_reminders", "prep_pace", "player_game_states", "player_conn_states",
                    "prep_force_end_ts", "seat_bond_stacks", "bond_stack_curves"})
                check(report.get(key).toString().equals(mobile.get(key).toString()), "LAN and capture agree for " + key);
            check(report.getJSONObject("player_game_states").getInt("2") == 3 && report.getLong("prep_force_end_ts") == (1L << 35),
                "LAN ready state and int64 deadline");
            check(config.getJSONArray("banned_operators").getString(0).equals("砾") &&
                config.getJSONArray("raw_banned_units").getJSONObject(0).getJSONArray("chess_identifiers").getInt(0) == 88,
                "LAN resolves and preserves ban identifiers");
            check("".equals(config.getString("mode_id")) && "yanShip".equals(config.getJSONArray("banned_bonds").getString(0)), "report mode and bans");
            check(report.getJSONObject("lineups").length() == 2, "observed seats only");
            check("Seat B".equals(report.getJSONObject("players").getString("2"))
                && report.getJSONObject("hp").getInt("2") == 9
                && report.getJSONObject("lineups").getJSONObject("2").getInt("shop_level") == 4, "legacy name, HP and shop level");
            BattleCaptureState.resetMatch();
            check(request(port, "state", pin, 200).isNull("report"), "reset clears shared report");
            check(LanHostServer.getState().getInt("peerCount") == 1, "paired remote");
            for (int i = 0; i < 8; i++) request(port, "pair", "0000", i < 7 ? 401 : 429);
            request(port, "pair", pin, 429);
            String changed = new JSONObject(LanHostServer.refreshPin()).getString("pin");
            check(!pin.equals(changed) && LanHostServer.getState().getInt("peerCount") == 0, "rotate and revoke");
            request(port, "pair", pin, 401);
            request(port, "pair", changed, 200);
        } finally { LanHostServer.setListening(false, "", ""); }
        check(!LanHostServer.isEnabled(), "stopped");
        try (ServerSocket reuse = new ServerSocket(port)) { check(reuse.isBound(), "host released port"); }
    }

    public static void main(String[] args) throws Exception {
        check(LanHostServer.isExcludedInterfaceName("tun0"), "exclude tun0");
        check(LanHostServer.isExcludedInterfaceName("rmnet0"), "exclude rmnet0");
        check(!LanHostServer.isExcludedInterfaceName("wlan0"), "keep wlan0");
        check(!LanHostServer.isExcludedInterfaceName("ap0"), "keep ap0");
        check(!LanHostServer.isExcludedInterfaceName("rndis0"), "keep rndis0");
        check(LanHostServer.pinMatches("4829", "4829"), "constant-time PIN match");
        check(!LanHostServer.pinMatches("4829", "4820"), "PIN mismatch");
        check(!LanHostServer.pinMatches("4829", "48x9"), "reject non-digit PIN");
        check(LanSyncBridge.isPrivateLanIpv4("127.0.0.1"), "loopback");
        check(LanSyncBridge.isPrivateLanIpv4("192.168.1.42"), "192.168");
        check(LanSyncBridge.isPrivateLanIpv4("10.12.0.8"), "10.x");
        check(LanSyncBridge.isPrivateLanIpv4("172.16.0.1"), "172.16");
        check(LanSyncBridge.isPrivateLanIpv4("172.31.255.254"), "172.31");
        check(!LanSyncBridge.isPrivateLanIpv4("172.32.0.1"), "reject 172.32");
        check(!LanSyncBridge.isPrivateLanIpv4("8.8.8.8"), "reject public");
        check(!LanSyncBridge.isPrivateLanIpv4("example.com"), "reject domain");

        String[] outHost = new String[1];
        int[] port = LanSyncBridge.parseHostPort("http://192.168.31.9:39527/api", outHost);
        check(port != null && port[0] == 39527 && "192.168.31.9".equals(outHost[0]), "parseHostPort with scheme");
        check(LanSyncBridge.classifyLanError(new java.net.ConnectException("ECONNREFUSED")).contains("防火墙"), "classify refused");
        check(LanSyncBridge.classifyLanError(new java.net.NoRouteToHostException("unreachable")).contains("Wi-Fi"), "classify no route");
        check(LanSyncBridge.classifyLanError(new java.net.SocketTimeoutException("timed out")).contains("超时"), "classify timeout");
        check(LanSyncBridge.parseHostPort("8.8.8.8:39527", outHost) == null, "reject public hostPort");
        check(LanSyncBridge.parseHostPort("192.168.1.1:80", outHost) == null, "reject privileged port");

        byte[] rawOk = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ok\":true,\"seq\":3}".getBytes(StandardCharsets.UTF_8);
        String body = LanSyncBridge.extractHttpBody(rawOk, rawOk.length);
        check("{\"ok\":true,\"seq\":3}".equals(body), "extract 200 JSON body");

        checkHost();
        System.out.println("LanSyncBridge: " + checks + " checks passed");
    }
}
