package ir.amber.hokm;

import android.content.res.AssetManager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Pattern;

public class LocalServer {
    public static final int DEFAULT_PORT = 8080;
    public static final int DISCOVERY_PORT = 45678;
    private static final String DISCOVERY_PREFIX = "EAD_HOKM|";
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final Pattern COURT_PATTERN = Pattern.compile("^/court/[KQJ][SHCD]\\.(webp|svg)$");
    private static final int MAX_WS_PAYLOAD = 4096;
    private static final Pattern PLAYER_ID = Pattern.compile("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}");

    private final AssetManager assets;
    private final int port;
    private final SecureRandom random = new SecureRandom();
    private final Map<String, Room> rooms = new ConcurrentHashMap<>();
    private final Set<Client> clients = new CopyOnWriteArraySet<>();

    private volatile boolean running = false;
    private volatile String hostName = "میزبان";
    private ServerSocket serverSocket;
    private ExecutorService pool;
    private ScheduledExecutorService scheduler;
    private SharedBot sharedBot;
    private boolean sharedBotUnavailable;

    public LocalServer(AssetManager assets, int port) {
        this.assets = assets;
        this.port = port;
    }

    public boolean isRunning() {
        return running;
    }

    public int getPort() {
        return port;
    }

    public synchronized void start(String hostName) throws IOException {
        if (hostName != null && !hostName.trim().isEmpty()) {
            this.hostName = hostName.trim();
        }
        if (running) return;
        ServerSocket ss = new ServerSocket();
        ss.setReuseAddress(true);
        ss.bind(new InetSocketAddress("0.0.0.0", port));
        this.serverSocket = ss;
        this.running = true;
        this.pool = Executors.newCachedThreadPool();
        this.scheduler = Executors.newSingleThreadScheduledExecutor();

        pool.execute(this::acceptLoop);
        scheduler.scheduleAtFixedRate(this::heartbeat, 15, 15, TimeUnit.SECONDS);
        scheduler.scheduleAtFixedRate(this::broadcastBeacon, 200, 1200, TimeUnit.MILLISECONDS);
    }

    public synchronized void stop() {
        running = false;
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) {
        }
        serverSocket = null;
        for (Client c : clients) {
            c.closeQuietly();
        }
        clients.clear();
        rooms.clear();
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        if (pool != null) {
            pool.shutdownNow();
            pool = null;
        }
    }

    private void acceptLoop() {
        while (running) {
            try {
                Socket socket = serverSocket.accept();
                socket.setTcpNoDelay(true);
                pool.execute(() -> handleConnection(socket));
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void handleConnection(Socket socket) {
        try {
            InputStream rawIn = new BufferedInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();

            String requestLine = readLineAscii(rawIn);
            if (requestLine == null || requestLine.isEmpty()) {
                socket.close();
                return;
            }
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                socket.close();
                return;
            }
            String rawPath = parts[1].split("\\?")[0];
            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLineAscii(rawIn)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    headers.put(
                            line.substring(0, idx).trim().toLowerCase(Locale.US),
                            line.substring(idx + 1).trim()
                    );
                }
            }

            String upgrade = headers.get("upgrade");
            String wsKey = headers.get("sec-websocket-key");
            if (upgrade != null && upgrade.equalsIgnoreCase("websocket")
                    && wsKey != null && "/room".equals(rawPath)) {
                String accept = computeAcceptKey(wsKey);
                String resp = "HTTP/1.1 101 Switching Protocols\r\n"
                        + "Upgrade: websocket\r\n"
                        + "Connection: Upgrade\r\n"
                        + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
                out.write(resp.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                Client client = new Client(socket, rawIn, out);
                clients.add(client);
                handleWebSocket(client);
                return;
            }

            // --- GET /ping endpoint ---
            if ("GET".equalsIgnoreCase(parts[0]) && "/ping".equals(rawPath)) {
                String body = "{\"ok\":true}";
                String hdr = "HTTP/1.1 200 OK\r\n"
                        + "Content-Type: application/json\r\n"
                        + "Content-Length: " + body.getBytes(StandardCharsets.UTF_8).length + "\r\n"
                        + "Access-Control-Allow-Origin: *\r\n"
                        + "Connection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                out.write(body.getBytes(StandardCharsets.UTF_8));
                out.flush();
                socket.close();
                return;
            }

            // --- GET /discover endpoint ---
            if ("GET".equalsIgnoreCase(parts[0]) && "/discover".equals(rawPath)) {
                String body = buildDiscoverJson();
                String hdr = "HTTP/1.1 200 OK\r\n"
                        + "Content-Type: application/json\r\n"
                        + "Content-Length: " + body.getBytes(StandardCharsets.UTF_8).length + "\r\n"
                        + "Access-Control-Allow-Origin: *\r\n"
                        + "Connection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                out.write(body.getBytes(StandardCharsets.UTF_8));
                out.flush();
                socket.close();
                return;
            }

            serveHttpAsset(rawPath, out);
            socket.close();
        } catch (Exception ignored) {
            try {
                socket.close();
            } catch (IOException ignored2) {
            }
        }
    }

    private void serveHttpAsset(String url, OutputStream out) throws IOException {
        boolean isHome = "/".equals(url) || "/index.html".equals(url);
        String assetPath;
        String contentType;
        if (isHome) {
            assetPath = "index.html";
            contentType = "text/html; charset=utf-8";
        } else if ("/online.js".equals(url) || "/profile.js".equals(url) || "/ai/hokm-engine.js".equals(url) || "/network.css".equals(url)) {
            assetPath = url.substring(1);
            contentType = url.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
        } else if (COURT_PATTERN.matcher(url).matches()) {
            assetPath = url.substring(1);
            contentType = url.endsWith(".svg") ? "image/svg+xml" : "image/webp";
        } else {
            byte[] body = "Not Found".getBytes(StandardCharsets.UTF_8);
            String hdr = "HTTP/1.1 404 Not Found\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.US_ASCII));
            out.write(body);
            out.flush();
            return;
        }

        byte[] data;
        try (InputStream is = assets.open(assetPath)) {
            data = readAllBytes(is);
        } catch (IOException e) {
            byte[] body = "Not Found".getBytes(StandardCharsets.UTF_8);
            String hdr = "HTTP/1.1 404 Not Found\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.US_ASCII));
            out.write(body);
            out.flush();
            return;
        }

        String hdr = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + data.length + "\r\n"
                + "X-Frame-Options: DENY\r\n"
                + "Cache-Control: no-cache\r\n"
                + "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.US_ASCII));
        out.write(data);
        out.flush();
    }

    private void handleWebSocket(Client client) {
        long windowStart = 0;
        int count = 0;
        ByteArrayOutputStream frag = new ByteArrayOutputStream();
        try {
            while (running && !client.closed) {
                int b0 = client.in.read();
                if (b0 < 0) break;
                int b1 = client.in.read();
                if (b1 < 0) break;

                boolean fin = (b0 & 0x80) != 0;
                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7F;
                if (len == 126) {
                    int hi = readByte(client.in);
                    int lo = readByte(client.in);
                    len = (hi << 8) | lo;
                } else if (len == 127) {
                    long v = 0;
                    for (int i = 0; i < 8; i++) v = (v << 8) | readByte(client.in);
                    len = v;
                }
                if (len < 0 || len > MAX_WS_PAYLOAD) break;
                byte[] maskKey = new byte[4];
                if (masked) readFully(client.in, maskKey);
                byte[] payload = new byte[(int) len];
                readFully(client.in, payload);
                if (masked) {
                    for (int i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
                }

                if (opcode == 0x8) break;
                if (opcode == 0x9) {
                    client.sendFrame(0xA, payload);
                    continue;
                }
                if (opcode == 0xA) {
                    client.alive = true;
                    continue;
                }
                if (opcode == 0x1 || opcode == 0x0) {
                    if (frag.size() + payload.length > MAX_WS_PAYLOAD) break;
                    frag.write(payload);
                    if (fin) {
                        String text = frag.toString(StandardCharsets.UTF_8.name());
                        frag.reset();
                        long now = System.currentTimeMillis();
                        if (now - windowStart > 1000) {
                            count = 0;
                            windowStart = now;
                        }
                        if (++count > 18) break;
                        onMessage(client, text);
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            detach(client, false);
            client.closeQuietly();
            clients.remove(client);
        }
    }

    private void onMessage(Client client, String raw) {
        JSONObject m;
        try {
            m = new JSONObject(raw);
        } catch (JSONException e) {
            return;
        }
        String kind = m.optString("kind", "");
        Room currentRoom = client.room;
        if (currentRoom != null) {
            if ("quit".equals(kind)) {
                detach(client, true);
                client.closeQuietly();
                return;
            }
            synchronized (currentRoom) {
                int seat = client.seatIndex;
                if (seat >= 0 && currentRoom.seats[seat] != null && currentRoom.seats[seat].ws == client) action(currentRoom, seat, m);
            }
            return;
        }

        if (!"join".equals(kind)) {
            reject(client, "درخواست نامعتبر است");
            return;
        }
        String name = m.optString("name", "").trim();
        if (name.isEmpty() || name.length() > 16) {
            reject(client, "نام معتبر وارد کنید");
            return;
        }
        String code = m.optString("code", "").trim();
        String token = m.optString("token", "").trim();
        Object rawId = m.opt("playerId");
        if (!(rawId instanceof String) || !PLAYER_ID.matcher((String) rawId).matches()) {
            reject(client, "پروفایل نسخهٔ ۱.۷ لازم است");
            return;
        }
        String playerId = (String) rawId;
        boolean createRoom = m.optBoolean("create", false);
        int target = 7;
        if (token.isEmpty() && (createRoom || code.isEmpty())) {
            Object rawTarget = m.opt("target");
            double value = rawTarget instanceof Number ? ((Number) rawTarget).doubleValue() : Double.NaN;
            if (!(value >= 1 && value <= 7 && value == Math.rint(value))) {
                reject(client, "تعداد دست باید عددی صحیح بین ۱ و ۷ باشد");
                return;
            }
            target = (int) value;
        }
        Room g = code.isEmpty() ? null : rooms.get(code);

        if (createRoom && token.isEmpty()) {
            // Explicitly requested to create a new room as host
            if (rooms.size() >= 100) {
                reject(client, "سرور پر است");
                return;
            }
            String newCode;
            do {
                newCode = String.valueOf(100000 + random.nextInt(900000));
            } while (rooms.containsKey(newCode));
            g = new Room(newCode, target);
            rooms.put(newCode, g);
        } else if (code.isEmpty() && token.isEmpty()) {
            // Auto-join: find an open waiting lobby room
            Room lobbyRoom = null;
            for (Room r : rooms.values()) {
                synchronized (r) {
                    if ("lobby".equals(r.stage)) {
                        // Check if room has open seats
                        boolean hasOpen = false;
                        for (Seat s : r.seats) {
                            if (s == null) { hasOpen = true; break; }
                        }
                        if (hasOpen) { lobbyRoom = r; break; }
                    }
                }
            }
            if (lobbyRoom != null) {
                g = lobbyRoom;
            } else {
                // No lobby room found, create a new one
                if (rooms.size() >= 100) {
                    reject(client, "سرور پر است");
                    return;
                }
                String newCode;
                do {
                    newCode = String.valueOf(100000 + random.nextInt(900000));
                } while (rooms.containsKey(newCode));
                g = new Room(newCode, target);
                rooms.put(newCode, g);
            }
        }
        if (g == null) {
            reject(client, "اتاق پیدا نشد");
            return;
        }

        int seatIdx;
        boolean reconnected = false;
        synchronized (g) {
            if (!token.isEmpty()) {
                seatIdx = -1;
                for (int k = 0; k < 4; k++) {
                    if (g.seats[k] != null && token.equals(g.seats[k].token) && playerId.equals(g.seats[k].playerId)) {
                        seatIdx = k;
                        break;
                    }
                }
                if (seatIdx < 0) {
                    reject(client, "نشست منقضی شده است");
                    return;
                }
                Client prev = g.seats[seatIdx].ws;
                if (prev != null && prev != client) {
                    prev.room = null;
                    prev.closeQuietly();
                }
                g.seats[seatIdx].name = name;
                g.seats[seatIdx].botControl = false;
                reconnected = !"lobby".equals(g.stage);
            } else {
                seatIdx = -1;
                for (int k = 0; k < 4; k++) {
                    if (g.seats[k] == null) {
                        seatIdx = k;
                        break;
                    }
                }
                if (seatIdx < 0 || !"lobby".equals(g.stage)) {
                    reject(client, "اتاق پر است");
                    return;
                }
                for (Seat s : g.seats) {
                    if (s != null && (playerId.equals(s.playerId) || name.equals(s.name))) {
                        reject(client, "نام یا شناسه قبلاً در اتاق استفاده شده است");
                        return;
                    }
                }
                String newToken = randomHex(24);
                g.seats[seatIdx] = new Seat(name, newToken);
                g.seats[seatIdx].playerId = playerId;
                if (g.hostToken == null) g.hostToken = newToken;
            }
            client.room = g;
            client.seatIndex = seatIdx;
            g.seats[seatIdx].ws = client;
            try {
                JSONObject joined = new JSONObject();
                joined.put("type", "joined");
                joined.put("token", g.seats[seatIdx].token);
                joined.put("code", g.code);
                send(client, joined);
            } catch (JSONException ignored) {
            }
            if (reconnected) {
                broadcastNotice(g, "«" + g.seats[seatIdx].name + "» دوباره متصل شد");
            }
            update(g);
        }
    }

    private void reject(Client client, String text) {
        try {
            JSONObject e = new JSONObject();
            e.put("type", "error");
            e.put("text", text);
            send(client, e);
        } catch (JSONException ignored) {
        }
        client.closeQuietly();
    }

    private void broadcastNotice(Room g, String text) {
        try {
            JSONObject n = new JSONObject();
            n.put("type", "notice");
            n.put("text", text);
            broadcast(g, n);
        } catch (JSONException ignored) {
        }
    }

    private boolean isConnected(Seat s) {
        return s != null && s.ws != null && !s.ws.closed;
    }

    private boolean isBotControlled(Seat s) {
        return s != null && (s.isBot || s.botControl);
    }

    private boolean isSeatActive(Seat s) {
        return s != null && (s.isBot || s.botControl || isConnected(s));
    }

    private boolean full(Room g) {
        for (Seat s : g.seats) {
            if (!isSeatActive(s)) return false;
        }
        return true;
    }

    private boolean hasConnectedHuman(Room g) {
        for (Seat s : g.seats) {
            if (s != null && !s.isBot && isConnected(s)) return true;
        }
        return false;
    }

    private int hostSeat(Room g) {
        if (g.hostToken != null) {
            for (int k = 0; k < 4; k++) {
                Seat s = g.seats[k];
                if (s != null && !s.isBot && g.hostToken.equals(s.token)) return k;
            }
        }
        for (int k = 0; k < 4; k++) {
            Seat s = g.seats[k];
            if (s != null && !s.isBot && isConnected(s)) {
                g.hostToken = s.token;
                return k;
            }
        }
        for (int k = 0; k < 4; k++) {
            if (g.seats[k] != null && !g.seats[k].isBot) return k;
        }
        return 0;
    }

    private int engineChoice(String method, String input) {
        if (sharedBotUnavailable) return -1;
        try {
            if (sharedBot == null) {
                try (InputStreamReader source = new InputStreamReader(assets.open("ai/hokm-engine.js"), StandardCharsets.UTF_8)) {
                    sharedBot = new SharedBot(source);
                }
            }
            return sharedBot.choose(method, input);
        } catch (IOException | RuntimeException | LinkageError error) {
            sharedBotUnavailable = true;
            android.util.Log.w("Hokm", "Shared bot unavailable; using local heuristic", error);
            return -1;
        }
    }

    private JSONArray botTrick(List<PlayCard> trick) throws JSONException {
        JSONArray out = new JSONArray();
        for (PlayCard x : trick) out.put(new JSONObject().put("p", x.p).put("c", x.c));
        return out;
    }

    private int botChooseTrump(int[] hand) {
        try {
            int choice = engineChoice("chooseTrump", new JSONArray(hand).toString());
            if (choice >= 0 && choice <= 3) return choice;
        } catch (JSONException ignored) { }
        int best = 0;
        double top = Double.NEGATIVE_INFINITY;
        boolean[] own = new boolean[52];
        for (int c : hand) own[c] = true;
        for (int k = 0; k < 4; k++) {
            double utility = 0;
            int outside = 0;
            for (int c : hand) {
                if (suit(c) != k) { outside |= 1 << suit(c); continue; }
                int r = rank(c);
                utility += 7 + r * .25 + Math.max(0, r - 8) * 1.6 + (r > 0 && own[c - 1] ? 1 : 0);
            }
            utility += Integer.bitCount(outside) * 1.5;
            if (utility > top) { top = utility; best = k; }
        }
        return best;
    }

    private int botChooseCard(Room g, int seatIdx) {
        int[] hand = g.hands[seatIdx];
        if (hand == null || hand.length == 0) return -1;
        try {
            JSONArray history = new JSONArray();
            for (List<PlayCard> t : g.publicTricks) history.put(botTrick(t));
            JSONObject view = new JSONObject().put("player", seatIdx).put("hand", new JSONArray(hand))
                .put("history", history).put("trick", botTrick(g.trick)).put("trump", g.trump)
                .put("tricks", new JSONArray(g.tricks)).put("hakem", g.hakem)
                .put("rounds", new JSONArray(g.rounds)).put("target", g.target);
            int choice = engineChoice("choose", view.toString());
            if (choice >= 0 && canPlay(g, seatIdx, choice)) return choice;
        } catch (JSONException ignored) { }
        // Public-information fallback if the embedded runtime is unavailable.
        boolean[] seen = new boolean[52];
        int[] voids = new int[4], ownCounts = new int[4];
        for (int c : hand) { seen[c] = true; ownCounts[suit(c)]++; }
        List<List<PlayCard>> observed = new ArrayList<>(g.publicTricks);
        observed.add(g.trick);
        for (List<PlayCard> t : observed) {
            if (t.isEmpty()) continue;
            int led = suit(t.get(0).c);
            for (PlayCard x : t) {
                seen[x.c] = true;
                if (suit(x.c) != led) voids[x.p] |= 1 << led;
            }
        }
        boolean leading = g.trick.isEmpty();
        int led = leading ? -1 : suit(g.trick.get(0).c);
        PlayCard before = leading ? null : trickWinner(g);
        double top = Double.NEGATIVE_INFINITY;
        int best = hand[0];
        for (int c : hand) {
            int k = suit(c);
            if (!leading && ownCounts[led] > 0 && k != led) continue;
            int lead = leading ? k : led;
            boolean isTrump = k == g.trump;
            int ownPower = cardScore(c, lead, g.trump);
            int winningSeat = before == null || ownPower > cardScore(before.c, lead, g.trump) ? seatIdx : before.p;
            int power = winningSeat == seatIdx ? ownPower : cardScore(before.c, lead, g.trump);
            boolean vulnerable = false;
            for (int i = 1; i <= 3 - g.trick.size() && !vulnerable; i += 2) {
                int enemy = (seatIdx + i) % 4;
                for (int x = 0; x < 52; x++) {
                    if (!seen[x] && (voids[enemy] & (1 << suit(x))) == 0 && cardScore(x, lead, g.trump) > power) {
                        vulnerable = true;
                        break;
                    }
                }
            }
            double score = -rank(c) * .11 - (isTrump ? 1.5 : 0) + (!isTrump && ownCounts[k] == 1 ? .45 : 0);
            if (((winningSeat ^ seatIdx) & 1) == 0) score += vulnerable ? 2.3 : 6;
            if (before != null && before.p == (seatIdx ^ 2) && winningSeat == seatIdx) score -= 1.6;
            if (leading && isTrump && !vulnerable && ownCounts[k] >= 3) score += 1.4;
            if (leading && !isTrump && rank(c) < 6 && (voids[seatIdx ^ 2] & (1 << k)) != 0) score += .8;
            if (score > top) { top = score; best = c; }
        }
        return best;
    }

    private boolean autoReadyBots(Room g) {
        if (!"end".equals(g.stage)) return false;
        boolean changed = false;
        for (int k = 0; k < 4; k++) {
            if (isBotControlled(g.seats[k]) && !g.ready.contains(k)) {
                g.ready.add(k);
                changed = true;
            }
        }
        return changed;
    }

    private void scheduleBotIfNeeded(Room g) {
        if (scheduler == null || !rooms.containsKey(g.code)) return;
        if (!full(g)) return;
        if ("end".equals(g.stage)) {
            boolean changed = autoReadyBots(g);
            if (g.ready.size() >= 4 && hasConnectedHuman(g)) {
                final int expectedRev = g.rev;
                scheduler.schedule(() -> {
                    synchronized (g) {
                        if (!rooms.containsKey(g.code) || !"end".equals(g.stage) || g.rev != expectedRev) return;
                        if (g.over) {
                            g.rounds = new int[]{0, 0};
                            g.history.clear();
                            g.round = 0;
                            g.over = false;
                            startHakemDraw(g);
                        } else {
                            dealRound(g);
                        }
                    }
                }, 600, TimeUnit.MILLISECONDS);
            } else if (changed) {
                for (int i = 0; i < 4; i++) sendState(g, i);
            }
            return;
        }
        if (!"trump".equals(g.stage) && !"play".equals(g.stage)) return;
        final int turnIdx = g.turn;
        if (!isBotControlled(g.seats[turnIdx])) return;
        final int expectedRev = g.rev;
        long delay = "trump".equals(g.stage) ? 750 : 620;
        scheduler.schedule(() -> {
            synchronized (g) {
                if (!rooms.containsKey(g.code) || g.rev != expectedRev || g.turn != turnIdx
                        || !full(g) || !isBotControlled(g.seats[turnIdx])) return;
                if ("trump".equals(g.stage)) {
                    g.trump = botChooseTrump(g.hands[turnIdx] == null ? new int[0] : g.hands[turnIdx]);
                    dealRemaining8(g);
                } else if ("play".equals(g.stage)) {
                    int c = botChooseCard(g, turnIdx);
                    if (c >= 0) executePlay(g, turnIdx, c);
                }
            }
        }, delay, TimeUnit.MILLISECONDS);
    }

    private void detach(Client client, boolean quit) {
        Room g = client.room;
        if (g == null) return;
        client.room = null;
        int idx = client.seatIndex;
        synchronized (g) {
            if (idx < 0 || idx >= 4) return;
            Seat seat = g.seats[idx];
            if (seat == null || seat.ws != client) return;
            seat.ws = null;
            if ("lobby".equals(g.stage)) {
                if (quit) {
                    g.seats[idx] = null;
                    if (seat.token != null && seat.token.equals(g.hostToken)) g.hostToken = null;
                    update(g);
                    return;
                }
                if (scheduler != null) {
                    Seat targetSeat = seat;
                    scheduler.schedule(() -> {
                        synchronized (g) {
                            if ("lobby".equals(g.stage) && g.seats[idx] == targetSeat && targetSeat.ws == null) {
                                g.seats[idx] = null;
                                if (targetSeat.token != null && targetSeat.token.equals(g.hostToken)) g.hostToken = null;
                                update(g);
                            }
                        }
                    }, 30, TimeUnit.SECONDS);
                }
                update(g);
                return;
            }
            if (quit) {
                if (!hasConnectedHuman(g)) {
                    rooms.remove(g.code);
                    return;
                }
                String oldName = seat.name;
                seat.isBot = true;
                seat.botControl = true;
                seat.token = null;
                if (!seat.name.contains("ربات")) seat.name = seat.name + " (ربات)";
                broadcastNotice(g, "«" + oldName + "» از میز خارج شد؛ ربات جایگزین شد");
                update(g);
                return;
            }
            seat.botControl = false;
            broadcastNotice(g, "اتصال «" + seat.name + "» قطع شد");
            update(g);
        }
    }

    private int suit(int c) {
        return c / 13;
    }

    private int rank(int c) {
        return c % 13;
    }

    private int cardScore(int c, int lead, int trump) {
        return rank(c) + (suit(c) == trump ? 30 : suit(c) == lead ? 15 : 0);
    }

    private PlayCard trickWinner(Room g) {
        int lead = suit(g.trick.get(0).c);
        PlayCard best = g.trick.get(0);
        int bestScore = cardScore(best.c, lead, g.trump);
        for (int i = 1; i < g.trick.size(); i++) {
            PlayCard cur = g.trick.get(i);
            int curScore = cardScore(cur.c, lead, g.trump);
            if (curScore > bestScore) {
                best = cur;
                bestScore = curScore;
            }
        }
        return best;
    }

    private List<Integer> buildDeck() {
        List<Integer> d = new ArrayList<>(52);
        for (int i = 0; i < 52; i++) d.add(i);
        Collections.shuffle(d, random);
        return d;
    }

    private void startHakemDraw(Room g) {
        g.stage = "hakem";
        g.hands = new int[4][];
        for (int i = 0; i < 4; i++) g.hands[i] = new int[0];
        g.trick.clear();
        g.tricks = new int[]{0, 0};
        g.trump = -1;
        g.hakemDraw.clear();
        g.hakemWinner = -1;
        g.ready.clear();
        g.deck = buildDeck();
        g.drawIdx = 1; // right of host (seat 0)
        update(g);
        scheduleHakemStep(g, 450);
    }

    private void scheduleHakemStep(Room g, long delayMs) {
        if (scheduler == null) return;
        scheduler.schedule(() -> {
            synchronized (g) {
                if (!rooms.containsKey(g.code) || !"hakem".equals(g.stage)) return;
                if (!full(g)) {
                    scheduleHakemStep(g, 500);
                    return;
                }
                int c = g.deck.remove(g.deck.size() - 1);
                int seat = g.drawIdx % 4;
                g.hakemDraw.add(new PlayCard(seat, c));
                if (g.hakemDraw.size() > 4) g.hakemDraw.remove(0);
                g.turn = seat;
                if (rank(c) == 12) {
                    g.hakem = seat;
                    g.hakemWinner = seat;
                    update(g);
                    if (scheduler != null) {
                        scheduler.schedule(() -> {
                            synchronized (g) {
                                if (!rooms.containsKey(g.code) || !"hakem".equals(g.stage)) return;
                                g.hakemDraw.clear();
                                dealRound(g);
                            }
                        }, 1900, TimeUnit.MILLISECONDS);
                    }
                    return;
                }
                update(g);
                g.drawIdx++;
                scheduleHakemStep(g, 460);
            }
        }, delayMs, TimeUnit.MILLISECONDS);
    }

    private void dealRound(Room g) {
        g.stage = "deal5";
        g.round++;
        g.trick.clear();
        g.publicTricks.clear();
        g.tricks = new int[]{0, 0};
        g.trump = -1;
        g.ready.clear();
        g.deck = buildDeck();
        List<List<Integer>> h = new ArrayList<>();
        for (int i = 0; i < 4; i++) h.add(new ArrayList<>());
        for (int i = 0; i < 20; i++) {
            int p = (g.hakem + (i / 5)) % 4;
            h.get(p).add(g.deck.remove(g.deck.size() - 1));
        }
        Set<Integer> uniq = new HashSet<>();
        for (int i = 0; i < 4; i++) {
            g.hands[i] = toIntArray(h.get(i));
            for (int c : g.hands[i]) uniq.add(c);
        }
        if (uniq.size() != 20) throw new IllegalStateException("Deal5 uniqueness failed");
        g.turn = g.hakem;
        final int rId = g.round;
        update(g);
        if (scheduler != null) {
            scheduler.schedule(() -> {
                synchronized (g) {
                    if (!rooms.containsKey(g.code) || !"deal5".equals(g.stage) || g.round != rId) return;
                    g.stage = "trump";
                    g.turn = g.hakem;
                    update(g);
                }
            }, 1500, TimeUnit.MILLISECONDS);
        }
    }

    private void dealRemaining8(Room g) {
        g.stage = "deal8";
        List<List<Integer>> h = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            List<Integer> list = new ArrayList<>();
            for (int c : g.hands[i]) list.add(c);
            h.add(list);
        }
        for (int i = 0; i < 32; i++) {
            int p = (g.hakem + (i / 4)) % 4;
            h.get(p).add(g.deck.remove(g.deck.size() - 1));
        }
        Set<Integer> uniq = new HashSet<>();
        for (int i = 0; i < 4; i++) {
            g.hands[i] = toIntArray(h.get(i));
            for (int c : g.hands[i]) uniq.add(c);
        }
        if (uniq.size() != 52) throw new IllegalStateException("Deal52 uniqueness failed");
        final int rId = g.round;
        update(g);
        if (scheduler != null) {
            scheduler.schedule(() -> {
                synchronized (g) {
                    if (!rooms.containsKey(g.code) || !"deal8".equals(g.stage) || g.round != rId) return;
                    g.stage = "play";
                    g.turn = g.hakem;
                    update(g);
                }
            }, 1700, TimeUnit.MILLISECONDS);
        }
    }

    private void finish(Room g) {
        g.stage = "end";
        int wt = g.tricks[0] >= 7 ? 0 : 1;
        int loserTricks = g.tricks[1 - wt];
        int ht = g.hakem % 2;
        int pts = 1;
        String note = g.tricks[0] + "-" + g.tricks[1];
        if (loserTricks == 0) {
            if (wt != ht) {
                pts = 3;
                note = "حاکم‌کت (+۳)";
            } else {
                pts = 2;
                note = "کُت (+۲)";
            }
        }
        g.rounds[wt] += pts;
        try {
            JSONObject row = new JSONObject();
            row.put("round", g.round);
            row.put("hakem", g.hakem);
            row.put("wt", wt);
            row.put("pts", pts);
            row.put("note", note);
            row.put("tricks", new JSONArray(g.tricks));
            g.history.add(0, row);
        } catch (JSONException ignored) {
        }
        if (wt != ht) g.hakem = (g.hakem + 1) % 4;
        g.over = g.rounds[0] >= g.target || g.rounds[1] >= g.target;
        autoReadyBots(g);
    }

    private boolean canPlay(Room g, int i, int c) {
        if (!contains(g.hands[i], c)) return false;
        if (g.trick.isEmpty()) return true;
        int lead = suit(g.trick.get(0).c);
        return suit(c) == lead || !hasSuit(g.hands[i], lead);
    }

    private boolean executePlay(Room g, int i, int c) {
        if (!canPlay(g, i, c)) return false;
        if (!g.trick.isEmpty()) {
            int lead = suit(g.trick.get(0).c);
            if (lead != g.trump && suit(c) == g.trump
                    && cardScore(c, lead, g.trump) > cardScore(trickWinner(g).c, lead, g.trump)) {
                g.cuts++;
            }
        }
        g.hands[i] = removeOne(g.hands[i], c);
        g.trick.add(new PlayCard(i, c));
        g.turn = (i + 1) % 4;
        if (g.trick.size() == 4) {
            g.turn = trickWinner(g).p;
            g.stage = "collect";
            g.tricks[g.turn % 2]++;
            final int cRound = g.round;
            if (scheduler != null) {
                scheduler.schedule(() -> {
                    synchronized (g) {
                        if (!rooms.containsKey(g.code) || !"collect".equals(g.stage) || g.round != cRound) return;
                        if (g.tricks[0] >= 7 || g.tricks[1] >= 7) {
                            finish(g);
                        } else {
                            g.stage = "play";
                            g.publicTricks.add(new ArrayList<>(g.trick));
                            g.trick.clear();
                        }
                        update(g);
                    }
                }, 1050, TimeUnit.MILLISECONDS);
            }
        }
        update(g);
        return true;
    }

    private void action(Room g, int i, JSONObject m) {
        String kind = m.optString("kind", "");
        if ("ping".equals(kind)) {
            Seat p = g.seats[i];
            if (isConnected(p)) {
                try {
                    JSONObject pong = new JSONObject();
                    pong.put("type", "pong");
                    pong.put("t", System.currentTimeMillis());
                    send(p.ws, pong);
                } catch (JSONException ignored) {
                }
            }
            return;
        }
        if ("sync".equals(kind)) {
            sendState(g, i);
            return;
        }
        if ("chat".equals(kind)) {
            boolean canChat = "end".equals(g.stage)
                    || "collect".equals(g.stage)
                    || ("play".equals(g.stage) && g.trick.isEmpty());
            if (!canChat) return;
            String text = m.optString("text", "").trim();
            if (text.isEmpty() || text.length() > 160) return;
            Seat p = g.seats[i];
            if (p == null) return;
            long now = System.currentTimeMillis();
            if (now - p.lastChat < 600) return;
            p.lastChat = now;
            try {
                JSONObject c = new JSONObject();
                c.put("type", "chat");
                c.put("name", p.name);
                c.put("text", text);
                broadcast(g, c);
            } catch (JSONException ignored) {
            }
            return;
        }
        if ("lobby".equals(g.stage) && "swap".equals(kind)) {
            if (i != hostSeat(g)) {
                sendState(g, i);
                return;
            }
            int a = m.optInt("a", -1);
            int b = m.optInt("b", -1);
            if (a < 0 || a > 3 || b < 0 || b > 3 || a == b) {
                sendState(g, i);
                return;
            }
            Seat tmp = g.seats[a];
            g.seats[a] = g.seats[b];
            g.seats[b] = tmp;
            if (g.seats[a] != null && g.seats[a].ws != null) g.seats[a].ws.seatIndex = a;
            if (g.seats[b] != null && g.seats[b].ws != null) g.seats[b].ws.seatIndex = b;
            update(g);
            return;
        }
        if ("lobby".equals(g.stage) && "begin".equals(kind)) {
            if (i != hostSeat(g)) {
                sendState(g, i);
                return;
            }
            if (m.optBoolean("fillBots", false)) {
                for (int k = 0; k < 4; k++) {
                    if (g.seats[k] == null) {
                        g.seats[k] = new Seat("ربات " + (k + 1), true);
                    }
                }
            }
            if (!full(g)) {
                sendState(g, i);
                return;
            }
            startHakemDraw(g);
            return;
        }
        if (!"lobby".equals(g.stage) && "setBot".equals(kind)) {
            int sIdx = m.optInt("seat", -1);
            if (sIdx < 0 || sIdx > 3) {
                sendState(g, i);
                return;
            }
            Seat target = g.seats[sIdx];
            if (target == null || target.isBot || isConnected(target)) {
                sendState(g, i);
                return;
            }
            target.botControl = m.optBoolean("enable", true);
            if (target.botControl) {
                broadcastNotice(g, "ربات تا اتصال مجدد جای «" + target.name + "» بازی می‌کند");
            }
            update(g);
            return;
        }
        if (!full(g)) {
            sendState(g, i);
            return;
        }
        if ("end".equals(g.stage) && "next".equals(kind) && !g.ready.contains(i)) {
            g.ready.add(i);
            autoReadyBots(g);
            if (g.ready.size() < 4) {
                update(g);
                return;
            }
            if (g.over) {
                g.rounds = new int[]{0, 0};
                g.history.clear();
                g.round = 0;
                g.over = false;
                startHakemDraw(g);
            } else {
                dealRound(g);
            }
            return;
        }
        if (i != g.turn || m.optInt("rev", -1) != g.rev) {
            sendState(g, i);
            return;
        }
        if ("trump".equals(g.stage) && "trump".equals(kind)) {
            int k = m.optInt("k", -1);
            if (k < 0 || k > 3) {
                sendState(g, i);
                return;
            }
            g.trump = k;
            dealRemaining8(g);
            return;
        }
        if ("play".equals(g.stage) && "play".equals(kind)) {
            int c = m.optInt("c", -1);
            if (!executePlay(g, i, c)) {
                sendState(g, i);
            }
            return;
        }
        sendState(g, i);
    }

    private JSONObject buildState(Room g, int i) throws JSONException {
        JSONObject s = new JSONObject();
        s.put("type", "state");
        s.put("code", g.code);
        s.put("target", g.target);
        s.put("stage", g.stage);
        s.put("turn", g.turn);
        s.put("round", g.round);
        s.put("rev", g.rev);
        s.put("hakem", g.hakem);
        s.put("hakemWinner", g.hakemWinner);
        s.put("trump", g.trump);
        s.put("over", g.over);
        s.put("cuts", g.cuts);
        s.put("me", i);
        s.put("hostSeat", hostSeat(g));

        JSONArray hd = new JSONArray();
        for (PlayCard pc : g.hakemDraw) {
            JSONObject o = new JSONObject();
            o.put("p", pc.p);
            o.put("c", pc.c);
            hd.put(o);
        }
        s.put("hakemDraw", hd);

        JSONArray tr = new JSONArray();
        for (PlayCard pc : g.trick) {
            JSONObject o = new JSONObject();
            o.put("p", pc.p);
            o.put("c", pc.c);
            tr.put(o);
        }
        s.put("trick", tr);

        s.put("tricks", new JSONArray(g.tricks));
        s.put("rounds", new JSONArray(g.rounds));
        s.put("history", new JSONArray(g.history));
        s.put("ready", new JSONArray(g.ready));

        JSONArray people = new JSONArray();
        JSONArray present = new JSONArray();
        JSONArray isBot = new JSONArray();
        JSONArray botControl = new JSONArray();
        for (int k = 0; k < 4; k++) {
            Seat seat = g.seats[k];
            people.put(seat == null ? JSONObject.NULL : seat.name);
            present.put(isConnected(seat));
            isBot.put(seat != null && seat.isBot);
            botControl.put(isBotControlled(seat));
        }
        s.put("people", people);
        s.put("present", present);
        s.put("isBot", isBot);
        s.put("botControl", botControl);

        JSONArray hand = new JSONArray();
        JSONArray counts = new JSONArray();
        for (int k = 0; k < 4; k++) {
            int[] hk = g.hands[k] == null ? new int[0] : g.hands[k];
            counts.put(hk.length);
            if (k == i) {
                for (int c : hk) hand.put(c);
            }
        }
        s.put("hand", hand);
        s.put("counts", counts);
        return s;
    }

    private void update(Room g) {
        g.rev++;
        g.touch = System.currentTimeMillis();
        for (int i = 0; i < 4; i++) {
            Seat p = g.seats[i];
            if (isConnected(p)) {
                try {
                    send(p.ws, buildState(g, i));
                } catch (JSONException ignored) {
                }
            }
        }
        scheduleBotIfNeeded(g);
    }

    private void sendState(Room g, int i) {
        Seat p = g.seats[i];
        if (p != null && p.ws != null && !p.ws.closed) {
            try {
                send(p.ws, buildState(g, i));
            } catch (JSONException ignored) {
            }
        }
    }

    private void broadcast(Room g, JSONObject obj) {
        for (Seat p : g.seats) {
            if (p != null && p.ws != null && !p.ws.closed) send(p.ws, obj);
        }
    }

    private void send(Client ws, JSONObject obj) {
        if (ws == null || ws.closed) return;
        ws.sendFrame(0x1, obj.toString().getBytes(StandardCharsets.UTF_8));
    }

    private void heartbeat() {
        for (Client c : clients) {
            if (!c.alive) {
                c.closeQuietly();
                continue;
            }
            c.alive = false;
            c.sendFrame(0x9, new byte[0]);
        }
        long now = System.currentTimeMillis();
        for (Map.Entry<String, Room> entry : rooms.entrySet()) {
            Room g = entry.getValue();
            boolean any = false;
            synchronized (g) {
                for (Seat s : g.seats) {
                    if (s != null && s.ws != null && !s.ws.closed) any = true;
                }
                if (!any && now - g.touch > 900_000L) rooms.remove(entry.getKey());
            }
        }
    }

    private void broadcastBeacon() {
        if (!running) return;
        String ip = getLocalIp();
        if (ip == null || ip.isEmpty() || "127.0.0.1".equals(ip)) return;
        try (DatagramSocket ds = new DatagramSocket()) {
            ds.setBroadcast(true);
            List<InetAddress> addresses = getBroadcastAddresses();
            for (Room room : rooms.values()) {
                byte[] data;
                synchronized (room) {
                    if (!hasConnectedHuman(room)) continue;
                    data = (DISCOVERY_PREFIX + describeRoom(room, ip).toString()).getBytes(StandardCharsets.UTF_8);
                }
                for (InetAddress bcast : addresses) {
                    try { ds.send(new DatagramPacket(data, data.length, bcast, DISCOVERY_PORT)); }
                    catch (IOException ignored) { }
                }
            }
        } catch (IOException | JSONException ignored) { }
    }

    public static String getLocalIp() {
        return selectPrioritizedIPv4(null);
    }

    private static List<InetAddress> getBroadcastAddresses() {
        List<InetAddress> list = new ArrayList<>();
        try {
            list.add(InetAddress.getByName("255.255.255.255"));
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface nif = ifaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    InetAddress b = ia.getBroadcast();
                    if (b != null) list.add(b);
                }
            }
        } catch (Exception ignored) {
        }
        return list;
    }

    public static JSONArray discoverRooms(int timeoutMs) {
        Map<String, JSONObject> found = new LinkedHashMap<>();
        try (DatagramSocket socket = new DatagramSocket(null)) {
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(DISCOVERY_PORT));
            socket.setSoTimeout(350);
            byte[] buf = new byte[512];
            long deadline = System.currentTimeMillis() + timeoutMs;
            while (System.currentTimeMillis() < deadline) {
                try {
                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                    socket.receive(pkt);
                    String text = new String(pkt.getData(), 0, pkt.getLength(), StandardCharsets.UTF_8);
                    if (!text.startsWith(DISCOVERY_PREFIX)) continue;
                    String payload = text.substring(DISCOVERY_PREFIX.length());
                    if (payload.startsWith("{")) {
                        JSONObject metadata = new JSONObject(payload);
                        found.put(metadata.getString("code"), metadata);
                        continue;
                    }
                    String[] p = text.split("\\|", 5);
                    if (p.length < 5) continue;
                    String code = p[1];
                    String prt = p[2];
                    String ip = p[3];
                    String name = p[4];
                    JSONObject obj = new JSONObject();
                    obj.put("code", code);
                    obj.put("url", "http://" + ip + ":" + prt);
                    obj.put("name", name);
                    found.put(code, obj);
                } catch (SocketTimeoutException ignored) {
                } catch (JSONException ignored) {
                }
            }
        } catch (IOException ignored) {
        }
        JSONArray arr = new JSONArray();
        for (JSONObject o : found.values()) arr.put(o);
        return arr;
    }

    private String randomHex(int bytes) {
        byte[] b = new byte[bytes];
        random.nextBytes(b);
        StringBuilder sb = new StringBuilder(bytes * 2);
        for (byte x : b) sb.append(String.format(Locale.US, "%02x", x));
        return sb.toString();
    }

    private static boolean contains(int[] a, int v) {
        for (int x : a) if (x == v) return true;
        return false;
    }

    private boolean hasSuit(int[] a, int st) {
        for (int x : a) if (suit(x) == st) return true;
        return false;
    }

    private static int[] removeOne(int[] a, int v) {
        int[] out = new int[a.length - 1];
        int k = 0;
        boolean skipped = false;
        for (int x : a) {
            if (!skipped && x == v) {
                skipped = true;
                continue;
            }
            out[k++] = x;
        }
        return out;
    }

    private static int[] toIntArray(List<Integer> list) {
        int[] a = new int[list.size()];
        for (int i = 0; i < list.size(); i++) a[i] = list.get(i);
        return a;
    }

    private static String computeAcceptKey(String wsKey) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-1");
        byte[] digest = md.digest((wsKey + WS_GUID).getBytes(StandardCharsets.US_ASCII));
        return Base64.getEncoder().encodeToString(digest);
    }

    private static String readLineAscii(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int prev = -1;
        while (true) {
            int b = in.read();
            if (b < 0) return bos.size() == 0 ? null : bos.toString("US-ASCII");
            if (b == '\n') {
                byte[] arr = bos.toByteArray();
                int len = (prev == '\r' && arr.length > 0) ? arr.length - 1 : arr.length;
                return new String(arr, 0, len, StandardCharsets.US_ASCII);
            }
            bos.write(b);
            prev = b;
        }
    }

    private static int readByte(InputStream in) throws IOException {
        int b = in.read();
        if (b < 0) throw new EOFException();
        return b;
    }

    private static void readFully(InputStream in, byte[] dst) throws IOException {
        int off = 0;
        while (off < dst.length) {
            int r = in.read(dst, off, dst.length - off);
            if (r < 0) throw new EOFException();
            off += r;
        }
    }

    private static byte[] readAllBytes(InputStream is) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int r;
        while ((r = is.read(buf)) >= 0) bos.write(buf, 0, r);
        return bos.toByteArray();
    }

    public static String discoverRoomsHybrid(List<String> candidateIps, int udpTimeoutMs) {
        // Run HTTP and UDP discovery in parallel
        final Map<String, JSONObject> found = new ConcurrentHashMap<>();

        // HTTP probes in parallel
        ExecutorService httpPool = Executors.newFixedThreadPool(Math.max(1, Math.min(candidateIps.size(), 8)));
        List<java.util.concurrent.Future<?>> futures = new ArrayList<>();

        for (String ip : candidateIps) {
            futures.add(httpPool.submit(() -> {
                try {
                    URL url = new URL("http://" + ip + ":" + LocalServer.DEFAULT_PORT + "/discover");
                    HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                    try {
                        conn.setConnectTimeout(600);
                        conn.setReadTimeout(600);
                        if (conn.getResponseCode() == 200) {
                            try (InputStream is = conn.getInputStream()) {
                                ByteArrayOutputStream body = new ByteArrayOutputStream();
                                byte[] buf = new byte[4096];
                                for (int n; (n = is.read(buf)) != -1;) {
                                    if (body.size() + n > 65536) return;
                                    body.write(buf, 0, n);
                                }
                                JSONObject reply = new JSONObject(body.toString("UTF-8"));
                                JSONArray list = reply.optJSONArray("rooms");
                                if (list == null) list = new JSONArray().put(reply);
                                for (int n = 0; n < list.length(); n++) {
                                    JSONObject obj = list.optJSONObject(n);
                                    if (obj != null && obj.optBoolean("found", false)) {
                                        obj.put("ip", ip);
                                        String key = ip + ":" + obj.optInt("port", DEFAULT_PORT) + ":" + obj.optString("code");
                                        found.put(key, obj);
                                    }
                                }
                            }
                        }
                    } finally {
                        conn.disconnect();
                    }
                } catch (Exception ignored) {
                }
            }));
        }

        // Wait for HTTP probes (up to 700ms to allow 600ms timeouts)
        long httpDeadline = System.currentTimeMillis() + 700;
        for (java.util.concurrent.Future<?> f : futures) {
            long remaining = httpDeadline - System.currentTimeMillis();
            if (remaining <= 0) break;
            try {
                f.get(remaining, TimeUnit.MILLISECONDS);
            } catch (Exception ignored) {
            }
        }
        httpPool.shutdownNow();

        // UDP discovery
        try (DatagramSocket socket = new DatagramSocket(null)) {
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(DISCOVERY_PORT));
            socket.setSoTimeout(Math.min(udpTimeoutMs, 2500));
            byte[] buf = new byte[512];
            long deadline = System.currentTimeMillis() + udpTimeoutMs;
            while (System.currentTimeMillis() < deadline) {
                try {
                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                    socket.receive(pkt);
                    String text = new String(pkt.getData(), 0, pkt.getLength(), StandardCharsets.UTF_8);
                    if (!text.startsWith(DISCOVERY_PREFIX)) continue;
                    String payload = text.substring(DISCOVERY_PREFIX.length());
                    if (payload.startsWith("{")) {
                        JSONObject metadata = new JSONObject(payload);
                        String key = metadata.getString("ip") + ":" + metadata.getInt("port") + ":" + metadata.getString("code");
                        found.put(key, metadata);
                        continue;
                    }
                    String[] p = text.split("\\|", 5);
                    if (p.length < 5) continue;
                    String discCode = p[1];
                    String discPort = p[2];
                    String discIp = p[3];
                    String discName = p[4];
                    String key = discIp + ":" + discPort + ":" + discCode;
                    if (!found.containsKey(key)) {
                        JSONObject obj = new JSONObject();
                        obj.put("ip", discIp);
                        obj.put("port", discPort);
                        obj.put("code", discCode);
                        obj.put("name", discName);
                        obj.put("host", discName);
                        obj.put("url", "ws://" + discIp + ":" + discPort + "/room");
                        found.put(key, obj);
                    }
                } catch (SocketTimeoutException ignored) {
                } catch (JSONException ignored) {
                }
            }
        } catch (IOException ignored) {
        }

        // Build result array
        JSONArray arr = new JSONArray();
        for (JSONObject o : found.values()) {
            arr.put(o);
        }
        return arr.toString();
    }

    private JSONObject describeRoom(Room r, String ip) throws JSONException {
        int playerCount = 0;
        for (Seat s : r.seats) if (s != null) playerCount++;
        Seat host = r.seats[hostSeat(r)];
        return new JSONObject().put("found", true).put("ip", ip).put("port", port)
            .put("code", r.code).put("name", r.code).put("host", host == null ? hostName : host.name)
            .put("target", r.target).put("players", playerCount).put("capacity", 4)
            .put("stage", "lobby".equals(r.stage) ? "lobby" : "in-game")
            .put("url", "ws://" + ip + ":" + port + "/room");
    }

    private String buildDiscoverJson() {
        try {
            JSONObject preferred = null;
            boolean openPreferred = false;
            JSONArray list = new JSONArray();
            String ip = getLocalIp();
            for (Room r : rooms.values()) {
                synchronized (r) {
                    if (!hasConnectedHuman(r)) continue;
                    JSONObject description = describeRoom(r, ip);
                    list.put(description);
                    boolean open = "lobby".equals(r.stage) && description.getInt("players") < 4;
                    if (preferred == null || (open && !openPreferred)) {
                        preferred = new JSONObject(description.toString());
                        openPreferred = open;
                    }
                }
            }
            if (preferred == null) preferred = new JSONObject().put("found", false);
            return preferred.put("rooms", list).toString();
        } catch (JSONException ignored) { }
        return "{\"found\":false}";
    }

    private static class Client {
        final Socket socket;
        final InputStream in;
        final OutputStream out;
        final Object writeLock = new Object();
        volatile boolean alive = true;
        volatile boolean closed = false;
        Room room;
        int seatIndex = -1;

        Client(Socket socket, InputStream in, OutputStream out) {
            this.socket = socket;
            this.in = in;
            this.out = out;
        }

        void sendFrame(int opcode, byte[] payload) {
            if (closed) return;
            synchronized (writeLock) {
                try {
                    out.write(0x80 | opcode);
                    if (payload.length <= 125) {
                        out.write(payload.length);
                    } else if (payload.length <= 65535) {
                        out.write(126);
                        out.write((payload.length >> 8) & 0xFF);
                        out.write(payload.length & 0xFF);
                    } else {
                        return;
                    }
                    out.write(payload);
                    out.flush();
                } catch (IOException e) {
                    closeQuietly();
                }
            }
        }

        void closeQuietly() {
            if (closed) return;
            closed = true;
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private static class Seat {
        String name;
        String token;
        String playerId;
        Client ws;
        boolean isBot = false;
        boolean botControl = false;
        long lastChat = 0;

        Seat(String name, String token) {
            this.name = name;
            this.token = token;
        }

        Seat(String name, boolean isBot) {
            this.name = name;
            this.token = null;
            this.isBot = isBot;
            this.botControl = isBot;
        }
    }

    private static class PlayCard {
        final int p;
        final int c;

        PlayCard(int p, int c) {
            this.p = p;
            this.c = c;
        }
    }

    private static class Room {
        final String code;
        final int target;
        String stage = "lobby";
        final Seat[] seats = new Seat[4];
        String hostToken = null;
        int[][] hands = new int[4][0];
        List<Integer> deck = new ArrayList<>();
        List<PlayCard> hakemDraw = new ArrayList<>();
        List<PlayCard> trick = new ArrayList<>();
        List<List<PlayCard>> publicTricks = new ArrayList<>();
        int[] tricks = new int[]{0, 0};
        int[] rounds = new int[]{0, 0};
        List<JSONObject> history = new ArrayList<>();
        List<Integer> ready = new ArrayList<>();
        int round = 0;
        int hakem = 0;
        int hakemWinner = -1;
        int trump = -1;
        int turn = 0;
        int drawIdx = 1;
        int rev = 0;
        int cuts = 0;
        boolean over = false;
        long touch = System.currentTimeMillis();

        Room(String code, int target) {
            this.code = code;
            this.target = target;
        }
    }

    public static String detectLocalIp() {
        return selectPrioritizedIPv4(null);
    }

    /**
     * Shared prioritized IPv4 selector.
     * Priority 1: WiFi/hotspot interfaces (ap, softap, swlan, wlan, wifi, tether, rndis) with private IPv4
     * Priority 2: Any UP non-loopback private IPv4
     * Avoid: cellular (rmnet, ccmtu, pdp, seth) and VPN (tun, tap, ppp)
     * Fallback: 192.168.43.1
     */
    public static String selectPrioritizedIPv4(List<String> preferredIps) {
        // First check preferred IPs list
        if (preferredIps != null) {
            for (String pref : preferredIps) {
                if (pref != null && !pref.isEmpty()) {
                    return pref;
                }
            }
        }

        String fallbackPrivate = null;
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface nif = ifaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                String nifName = nif.getName() != null ? nifNameLower(nif.getName()) : "";

                // Skip cellular and VPN interfaces
                if (isCellularOrVpn(nifName)) continue;

                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String host = addr.getHostAddress();
                    if (host == null || !isPrivateIPv4(host)) continue;

                    // Priority 1: WiFi/hotspot interfaces
                    if (isWifiInterface(nifName)) {
                        return host;
                    }
                    // Remember as fallback
                    if (fallbackPrivate == null) {
                        fallbackPrivate = host;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return fallbackPrivate != null ? fallbackPrivate : "192.168.43.1";
    }

    private static String nifNameLower(String name) {
        return name.toLowerCase(Locale.US);
    }

    private static boolean isCellularOrVpn(String nifLower) {
        return nifLower.startsWith("rmnet") || nifLower.startsWith("ccmni")
                || nifLower.startsWith("pdp") || nifLower.startsWith("seth")
                || nifLower.startsWith("tun") || nifLower.startsWith("tap")
                || nifLower.startsWith("ppp");
    }

    private static boolean isWifiInterface(String nifLower) {
        return nifLower.startsWith("ap") || nifLower.startsWith("softap")
                || nifLower.startsWith("swlan") || nifLower.startsWith("wlan")
                || nifLower.startsWith("wifi") || nifLower.startsWith("tether")
                || nifLower.startsWith("rndis");
    }

    private static boolean isPrivateIPv4(String ip) {
        if (ip.startsWith("192.168.")) return true;
        if (ip.startsWith("10.")) return true;
        if (ip.startsWith("172.")) {
            try {
                String[] parts = ip.split("\\.");
                if (parts.length >= 2) {
                    int second = Integer.parseInt(parts[1]);
                    if (second >= 16 && second <= 31) return true;
                }
            } catch (NumberFormatException ignored) {
            }
        }
        return false;
    }
}
