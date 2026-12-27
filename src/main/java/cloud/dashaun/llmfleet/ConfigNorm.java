package cloud.dashaun.llmfleet;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Config normalization, mirroring the Python monitor's rules exactly. */
public final class ConfigNorm {

    public static final Set<String> ENGINE_TYPES =
            Set.of("auto", "llamacpp", "seppia", "basalt", "strata",
                    "ollama", "vllm", "tensorfold");
    public static final Set<String> UI_THEMES = Set.of(
            "aurora", "basalt", "ember", "midnight", "forest", "void", "daylight", "paper");
    public static final Set<Integer> UI_CHART_WINDOWS = Set.of(60, 180, 600, 3600, 43200);
    public static final List<String> HEX_IDLE_ANIMS =
            List.of("fadescan", "raining", "flame", "matrix", "snake", "random");

    private ConfigNorm() {
    }

    /** Seconds between engine/GPU samples (clamped 0.1..60, default 0.25). */
    public static double pollIntervalS(Map<String, Object> cfg) {
        Double v = Json.dbl(cfg.get("poll_interval_s"));
        if (v == null) {
            v = 0.25;
        }
        return Math.max(0.1, Math.min(v, 60.0));
    }

    /**
     * Seconds between background-engine samples (clamped 0.5..60, default 2.0).
     * The display engine always polls at poll_interval_s; every other engine is
     * only re-sampled once this interval elapses, which keeps the poll loop cheap
     * while the headline stays smooth.
     */
    public static double backgroundPollS(Map<String, Object> cfg) {
        Double v = Json.dbl(cfg.get("background_poll_interval_s"));
        if (v == null) {
            v = 2.0;
        }
        return Math.max(0.5, Math.min(v, 60.0));
    }

    /** How long SQLite history rows are kept (default 72 h, min 1 h). */
    public static double retentionSeconds(Map<String, Object> cfg) {
        Object rh = cfg.get("retention_hours");
        if (rh != null) {
            Double v = Json.dbl(rh);
            if (v != null) {
                return Math.max(3600.0, v * 3600.0);
            }
        }
        Object rd = cfg.get("retention_days");
        if (rd != null) {
            Double v = Json.dbl(rd);
            if (v != null) {
                return Math.max(3600.0, v * 86400.0);
            }
        }
        return 72.0 * 3600.0;
    }

    /** Browser /api/state poll; defaults to one sample per engine poll. */
    public static int uiRefreshMs(Map<String, Object> cfg, double pollS) {
        Long l = Json.toLong(cfg.get("ui_refresh_ms"));
        int ms = l != null ? l.intValue() : (int) Math.round(pollS * 1000);
        return Math.max(100, Math.min(ms, 5000));
    }

    /** Dashboard preferences stored in config.json (shared by all browsers). */
    public static Map<String, Object> normalizeUi(Map<String, Object> raw) {
        Map<String, Object> blob = raw.get("ui") instanceof Map<?, ?> m
                ? asStrMap(m) : Map.of();
        String theme = firstTruthy(blob.get("theme"), raw.get("theme"), "aurora");
        theme = theme.strip();
        if (!UI_THEMES.contains(theme)) {
            theme = "aurora";
        }
        Long dwLong = Json.toLong(firstTruthy(blob.get("default_chart_window_s"),
                raw.get("default_chart_window_s")));
        int dw = dwLong != null ? dwLong.intValue() : 60;
        if (!UI_CHART_WINDOWS.contains(dw)) {
            dw = 60;
        }
        String tu = firstTruthy(blob.get("temp_unit"), raw.get("temp_unit"), "celsius")
                .strip().toLowerCase();
        if (tu.equals("f") || tu.equals("fahrenheit") || tu.equals("farenheit")) {
            tu = "fahrenheit";
        } else if (!tu.equals("celsius")) {
            tu = "celsius";
        }
        Object rm = blob.containsKey("reduce_motion")
                ? blob.get("reduce_motion") : raw.getOrDefault("reduce_motion", false);
        Object co = blob.get("chart_order");
        List<Object> coList = co instanceof List<?> l ? new ArrayList<Object>(l) : List.of();
        Set<String> seen = new LinkedHashSet<>();
        List<String> chartOrder = new ArrayList<>();
        for (Object k : coList) {
            String key = String.valueOf(k == null ? "" : k).strip();
            if (!key.isEmpty() && seen.add(key)) {
                chartOrder.add(key);
            }
        }
        if (chartOrder.size() > 64) {
            chartOrder = chartOrder.subList(0, 64);
        }
        String dm = firstTruthy(blob.get("dashboard_mode"), "standard").strip().toLowerCase();
        if (!dm.equals("standard") && !dm.equals("hex")) {
            dm = "standard";
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("theme", theme);
        out.put("default_chart_window_s", dw);
        out.put("reduce_motion", Boolean.TRUE.equals(Json.bool(rm)));
        out.put("temp_unit", tu);
        out.put("hex_idle_prefill", hexAnim(blob.get("hex_idle_prefill")));
        out.put("hex_idle_ctx", hexAnim(blob.get("hex_idle_ctx")));
        out.put("chart_order", chartOrder);
        out.put("dashboard_mode", dm);
        return out;
    }

    private static String hexAnim(Object v) {
        String s = firstTruthy(v, "fadescan").strip().toLowerCase();
        return HEX_IDLE_ANIMS.contains(s) ? s : "fadescan";
    }

    public static Map<String, Object> normalizeEngine(Object ecfg) {
        if (!(ecfg instanceof Map<?, ?> m)) {
            return null;
        }
        Map<String, Object> e = asStrMap(m);
        String name = Json.str(e.get("name"), "").strip();
        String url = Json.str(e.get("url"), "").strip();
        if (name.isEmpty() || url.isEmpty()) {
            return null;
        }
        String etype = Json.str(e.get("type"), "auto").strip().toLowerCase();
        if (!ENGINE_TYPES.contains(etype)) {
            etype = "auto";
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("name", name);
        out.put("type", etype);
        out.put("url", url);
        String apiKey = Json.str(e.get("api_key"), "").strip();
        if (!apiKey.isEmpty()) {
            out.put("api_key", apiKey);
        }
        if (Boolean.FALSE.equals(e.get("enabled"))) {
            out.put("enabled", false);
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> normalizeMonitorConfig(Object raw) {
        if (!(raw instanceof Map<?, ?>)) {
            throw new IllegalArgumentException("config must be a JSON object");
        }
        Map<String, Object> src = asStrMap((Map<?, ?>) raw);
        Object enginesIn = src.get("engines");
        if (!(enginesIn instanceof List<?>)) {
            throw new IllegalArgumentException("engines must be a list");
        }
        List<Map<String, Object>> engines = new ArrayList<>();
        for (Object item : (List<?>) enginesIn) {
            Map<String, Object> eng = normalizeEngine(item);
            if (eng != null) {
                engines.add(eng);
            }
        }
        if (engines.isEmpty()) {
            throw new IllegalArgumentException("at least one engine is required");
        }
        Map<String, Object> out = new LinkedHashMap<>(src);
        out.put("engines", engines);
        out.put("poll_interval_s", pollIntervalS(out));
        out.put("background_poll_interval_s", backgroundPollS(out));
        out.put("ui_refresh_ms", uiRefreshMs(out, (Double) out.get("poll_interval_s")));
        out.put("retention_hours", Math.max(1.0, retentionSeconds(out) / 3600.0));
        Object disks = src.getOrDefault("disks", List.of("sda", "sdb"));
        if (!(disks instanceof List<?>)) {
            throw new IllegalArgumentException("disks must be a list of device names");
        }
        List<String> diskList = new ArrayList<>();
        for (Object d : (List<?>) disks) {
            String s = String.valueOf(d).strip();
            if (!s.isEmpty()) {
                diskList.add(s);
            }
        }
        out.put("disks", diskList);
        if (src.containsKey("display_engine")) {
            Object disp = src.get("display_engine");
            if (disp == null || "".equals(disp)) {
                out.put("display_engine", null);
            } else {
                String name = String.valueOf(disp).strip();
                boolean found = engines.stream().anyMatch(e -> name.equals(e.get("name")));
                if (!found) {
                    throw new IllegalArgumentException(
                            "display_engine '" + name + "' is not configured");
                }
                out.put("display_engine", name);
            }
        }
        out.put("ui", normalizeUi(out));
        String host = Json.str(src.get("listen_host"), "0.0.0.0").strip();
        out.put("listen_host", host.isEmpty() ? "0.0.0.0" : host);
        out.put("allow_config_write", !Boolean.FALSE.equals(src.getOrDefault("allow_config_write", true)));
        return out;
    }

    /** Atomic write: temp file then rename, pretty JSON with trailing newline. */
    public static void saveMonitorConfig(String path, Map<String, Object> cfg) throws IOException {
        String json = Json.mapper().writerWithDefaultPrettyPrinter().writeValueAsString(cfg) + "\n";
        Path tmp = Path.of(path + ".tmp");
        Files.writeString(tmp, json, StandardCharsets.UTF_8);
        Files.move(tmp, Path.of(path), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
    }

    /** Configured drive names (trimmed, empties dropped). */
    public static List<String> disksList(Map<String, Object> cfg) {
        List<String> out = new ArrayList<>();
        if (cfg.get("disks") instanceof List<?> l) {
            for (Object d : l) {
                String s = String.valueOf(d).strip();
                if (!s.isEmpty()) {
                    out.add(s);
                }
            }
        }
        return out;
    }

    /** Configured engine entries as maps. */
    @SuppressWarnings("unchecked")
    public static List<Map<String, Object>> engineList(Map<String, Object> cfg) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (cfg.get("engines") instanceof List<?> l) {
            for (Object e : l) {
                if (e instanceof Map<?, ?> m) {
                    out.add((Map<String, Object>) m);
                }
            }
        }
        return out;
    }

    /** Python truthiness: not None, not empty string, not zero/false. */
    static boolean truthy(Object v) {
        if (v == null) {
            return false;
        }
        if (v instanceof Boolean b) {
            return b;
        }
        if (v instanceof String s) {
            return !s.isEmpty();
        }
        if (v instanceof Number n) {
            return n.doubleValue() != 0;
        }
        if (v instanceof Map<?, ?> m) {
            return !m.isEmpty();
        }
        if (v instanceof java.util.Collection<?> c) {
            return !c.isEmpty();
        }
        return true;
    }

    static String firstTruthy(Object... values) {
        for (Object v : values) {
            if (truthy(v)) {
                return String.valueOf(v);
            }
        }
        return "";
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asStrMap(Map<?, ?> m) {
        return (Map<String, Object>) m;
    }
}