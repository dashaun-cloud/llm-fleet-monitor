package ai.dashaun.llmmonitor;

import java.io.IOException;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The REST contract dashboard.js polls: state, history, config, and the log
 * session endpoints (Python {@code make_handler}).
 */
@RestController
public class ApiController {

    private static final int MAX_BODY = 65536;

    private final Monitor monitor;

    public ApiController(Monitor monitor) {
        this.monitor = monitor;
    }

    @GetMapping("/api/state")
    public ResponseEntity<Map<String, Object>> state() {
        return json(monitor.get());
    }

    @GetMapping("/api/history")
    public ResponseEntity<Map<String, Object>> history(
            @RequestParam(name = "window", defaultValue = "60") String windowRaw,
            @RequestParam(name = "engine", defaultValue = "") String engine) throws SQLException {
        long window = 60;
        try {
            window = Long.parseLong(windowRaw.strip());
        } catch (NumberFormatException e) {
            // non-numeric window keeps the default, like the Python handler
        }
        int w = (int) Math.max(10, Math.min(window, (long) monitor.retentionSeconds()));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("window", w);
        out.put("points", monitor.series(w, engine));
        return json(out);
    }

    @GetMapping("/api/config")
    public ResponseEntity<Map<String, Object>> config() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("config", monitor.publicConfig());
        out.put("writable", monitor.configWritable());
        return json(out);
    }

    @PostMapping("/api/config")
    public ResponseEntity<Map<String, Object>> saveConfig(HttpServletRequest request) {
        String body = readBody(request);
        if (!monitor.configWritable()) {
            return json(HttpStatus.FORBIDDEN, Map.of("ok", false,
                    "error", "config writes are disabled"));
        }
        if (body != null && body.length() > MAX_BODY) {
            return json(HttpStatus.CONTENT_TOO_LARGE, Map.of("ok", false, "error", "payload too large"));
        }
        Map<String, Object> payload;
        try {
            payload = parseBody(body);
        } catch (Exception e) {
            return json(HttpStatus.BAD_REQUEST, Map.of("ok", false, "error", String.valueOf(e.getMessage())));
        }
        Object cfgIn = payload.get("config") != null ? payload.get("config") : payload;
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> cfgMap = (Map<String, Object>) cfgIn;
            Map<String, Object> saved = monitor.saveConfig(cfgMap);
            return json(Map.of("ok", true, "config", saved));
        } catch (ClassCastException e) {
            return json(HttpStatus.BAD_REQUEST, Map.of("ok", false, "error", "config must be an object"));
        } catch (IllegalArgumentException e) {
            return json(HttpStatus.BAD_REQUEST, Map.of("ok", false, "error", e.getMessage()));
        } catch (IOException e) {
            return json(HttpStatus.INTERNAL_SERVER_ERROR, Map.of("ok", false,
                    "error", "could not write config: " + e.getMessage()));
        }
    }

    @GetMapping("/api/logs")
    public ResponseEntity<Map<String, Object>> logs() throws SQLException {
        return json(Map.of("logs", monitor.history().logList()));
    }

    @GetMapping("/api/log/compare")
    public ResponseEntity<Map<String, Object>> logCompare(
            @RequestParam(name = "ids", defaultValue = "") String ids) throws SQLException {
        List<Long> parsed = new ArrayList<>();
        for (String tok : ids.split(",")) {
            try {
                parsed.add(Long.parseLong(tok.strip()));
            } catch (NumberFormatException e) {
                // skip non-numeric tokens like the Python handler
            }
        }
        if (parsed.size() > 8) {
            parsed = parsed.subList(0, 8);
        }
        return json(Map.of("logs", monitor.history().logCompare(parsed)));
    }

    @PostMapping("/api/log/start")
    public ResponseEntity<Map<String, Object>> logStart() throws SQLException {
        Map<String, Object> active = monitor.history().activeLog();
        if (active != null) {
            return json(Map.of("ok", true, "log", active));
        }
        double now = System.currentTimeMillis() / 1000.0;
        String eng = "";
        for (Object e : Json.asList(monitor.get().get("engines"))) {
            Map<String, Object> em = Json.asMap(e);
            if (Boolean.TRUE.equals(em.get("online"))) {
                eng = Json.str(em.get("name"), "");
                break;
            }
        }
        long lid = monitor.history().logStart(now, eng);
        Map<String, Object> log = new LinkedHashMap<>();
        log.put("id", lid);
        log.put("name", null);
        log.put("started_at", now);
        return json(Map.of("ok", true, "log", log));
    }

    @PostMapping("/api/log/stop")
    public ResponseEntity<Map<String, Object>> logStop(HttpServletRequest request)
            throws SQLException {
        String body = readBody(request);
        try {
            monitor.history().logStop(id(body));
            return json(Map.of("ok", true));
        } catch (LogIdException e) {
            return json(HttpStatus.BAD_REQUEST, Map.of("ok", false, "error", "bad id"));
        } catch (SQLException e) {
            return json(HttpStatus.INTERNAL_SERVER_ERROR, Map.of("ok", false, "error", e.getMessage()));
        }
    }

    @PostMapping("/api/log/save")
    public ResponseEntity<Map<String, Object>> logSave(HttpServletRequest request)
            throws SQLException {
        String body = readBody(request);
        Map<String, Object> payload;
        try {
            payload = parseBody(body);
        } catch (Exception e) {
            return json(HttpStatus.BAD_REQUEST, Map.of("ok", false, "error", "bad json"));
        }
        try {
            String name = monitor.history().logSave(id(body), Json.str(payload.get("name"), null));
            return json(Map.of("ok", true, "name", name));
        } catch (LogIdException e) {
            return json(HttpStatus.BAD_REQUEST, Map.of("ok", false, "error", "bad id"));
        } catch (SQLException e) {
            return json(HttpStatus.INTERNAL_SERVER_ERROR, Map.of("ok", false, "error", e.getMessage()));
        }
    }

    @PostMapping("/api/log/discard")
    public ResponseEntity<Map<String, Object>> logDiscard(HttpServletRequest request)
            throws SQLException {
        String body = readBody(request);
        try {
            monitor.history().logDelete(id(body));
            return json(Map.of("ok", true));
        } catch (LogIdException e) {
            return json(HttpStatus.BAD_REQUEST, Map.of("ok", false, "error", "bad id"));
        } catch (SQLException e) {
            return json(HttpStatus.INTERNAL_SERVER_ERROR, Map.of("ok", false, "error", e.getMessage()));
        }
    }

    /** Raw request body regardless of content type, like the Python handler. */
    private static String readBody(HttpServletRequest request) {
        try {
            return new String(request.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        } catch (IOException e) {
            return "";
        }
    }

    private static Map<String, Object> parseBody(String body) throws Exception {
        if (body == null || body.isBlank()) {
            return Map.of();
        }
        Object parsed = Json.parse(body);
        return Json.asMap(parsed);
    }

    private static long id(String body) {
        try {
            Object v = parseBody(body).get("id");
            Long l = Json.toLong(v);
            if (l == null) {
                throw new LogIdException();
            }
            return l;
        } catch (Exception e) {
            throw new LogIdException();
        }
    }

    private static final class LogIdException extends RuntimeException {
    }

    private static ResponseEntity<Map<String, Object>> json(Map<String, Object> body) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(body);
    }

    private static ResponseEntity<Map<String, Object>> json(HttpStatus status, Map<String, Object> body) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(body);
    }
}