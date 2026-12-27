package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Shared helpers for the Basalt family (Basalt and Strata share the JSON
 * /metrics dialect) plus the auto-detector's family probe.
 */
public final class BasaltSupport {

    public static final double BASALT_MIN_READ = 512; // match serve/web/topbar.js
    public static final double PREFILL_HIST_CAP = 15000.0; // drop absurd live-mean spikes

    private BasaltSupport() {
    }

    public static boolean isBasaltMetrics(Object payload) {
        Map<String, Object> m = Json.asMap(payload);
        return !m.isEmpty() && m.containsKey("engine") && m.containsKey("live");
    }

    /** 'basalt', 'strata', or null when neither marker answers. */
    public static String detectBasaltFamily(Fetcher fetcher, String base) {
        try {
            Map<String, Object> h = Json.asMap(fetcher.get(base + "/health", 2, true));
            String svc = Json.str(h.get("service"), "").strip().toLowerCase();
            if (svc.equals("basalt") || svc.equals("strata")) {
                return svc;
            }
        } catch (Exception e) {
            // fall through to the metrics probe
        }
        try {
            Object j = fetcher.get(base + "/metrics", 2, true);
            if (isBasaltMetrics(j)) {
                return "basalt";
            }
        } catch (Exception e) {
            // neither marker answered
        }
        return null;
    }

    /** Basalt and Strata share the collector and the chart zero-baseline semantics. */
    public static boolean engineIsBasalt(EngineState engine) {
        if (engine == null) {
            return false;
        }
        return engineIsBasaltType(engine.type, engine.details);
    }

    /** Basalt and Strata share the collector and the chart zero-baseline semantics. */
    public static boolean engineIsBasalt(Map<String, Object> engine) {
        if (engine == null || engine.isEmpty()) {
            return false;
        }
        return engineIsBasaltType(Json.str(engine.get("type"), ""), Json.asMap(engine.get("details")));
    }

    private static boolean engineIsBasaltType(String type, Map<String, Object> details) {
        if (type.equals("basalt") || type.equals("strata")) {
            return true;
        }
        if (type.equals("auto")) {
            String detected = Json.str(Json.asMap(details).get("detected"), "");
            return detected.equals("basalt") || detected.equals("strata");
        }
        return false;
    }

    public static long readTokens(Map<String, Object> req) {
        if (req == null || req.isEmpty()) {
            return 0;
        }
        long prompt = nvlLong(req.get("prompt_tokens"));
        long reused = nvlLong(req.get("reused"));
        return Math.max(0, prompt - reused);
    }

    public static boolean realRead(Map<String, Object> req) {
        if (req == null || req.isEmpty()) {
            return false;
        }
        Double ms = Json.dbl(req.get("prompt_ms"));
        if (ms == null || ms <= 0) {
            return false;
        }
        return readTokens(req) >= BASALT_MIN_READ;
    }

    /** (prompt - reused) / read time, same as Basalt readRate(). */
    public static Double readRate(Map<String, Object> req) {
        if (!realRead(req)) {
            return null;
        }
        double ms = Json.dbl(req.get("prompt_ms"));
        return readTokens(req) / (ms / 1000.0);
    }

    /** Match Basalt console: live rate while busy, else last finished request. */
    public record Speed(Double prefillTokS, Double decodeTokS, boolean decodeLive, boolean prefillLive) {
    }

    public static Speed basaltSpeed(Map<String, Object> live, List<Object> slots, List<Object> recent) {
        Map<String, Object> lv = live == null ? Map.of() : live;
        List<Object> rc = recent == null ? List.of() : recent;
        boolean generating = "generating".equals(lv.get("state"));
        boolean reading = "reading".equals(lv.get("state"));

        Double lastDec = null;
        for (Object r : rc) {
            Map<String, Object> req = Json.asMap(r);
            Double v = Json.dbl(req.get("decode_tok_s"));
            if (v != null && v > 0) {
                lastDec = v;
                break;
            }
        }
        boolean liveDec = false;
        Double dec = lastDec;
        Double tok = Json.dbl(lv.get("tok_s"));
        if (generating && tok != null && tok > 0) {
            dec = tok;
            liveDec = true;
        }

        Double lastPre = null;
        for (Object r : rc) {
            Double rr = readRate(Json.asMap(r));
            if (rr != null) {
                lastPre = rr;
                break;
            }
        }
        Double preMean = Json.dbl(lv.get("prefill_tok_s_mean"));
        boolean livePre = reading && preMean != null && preMean > 0;
        Double pre = livePre ? preMean : lastPre;

        return new Speed(
                pre != null ? round1(pre) : null,
                dec != null ? (double) Math.round(dec) : null,
                liveDec, livePre);
    }

    public static String basaltStatus(Map<String, Object> live, List<Object> slots) {
        Map<String, Object> lv = live == null ? Map.of() : live;
        String state = Json.str(lv.get("state"), "").toLowerCase();
        String phase = Json.str(lv.get("phase"), "").toLowerCase();
        for (Object s : slots == null ? List.<Object>of() : slots) {
            Map<String, Object> slot = Json.asMap(s);
            if (Boolean.TRUE.equals(slot.get("is_processing"))
                    && "decoding".equals(Json.str(slot.get("state"), "").toLowerCase())) {
                return "generating";
            }
        }
        if (state.equals("generating") || nvlDbl(lv.get("generated")) > 0) {
            return "generating";
        }
        if (phase.contains("read") || state.equals("reading")) {
            return "thinking";
        }
        Map<String, Object> slotStat = Json.asMap(lv.get("slots"));
        long depth = nvlLong(slotStat.get("queue_depth"));
        long active = nvlLong(slotStat.get("active"));
        if (depth > active) {
            return "queued";
        }
        return "idle";
    }

    public static Double hitValue(Object hit) {
        if (hit == null) {
            return null;
        }
        if (hit instanceof Number n) {
            return n.doubleValue();
        }
        if (hit instanceof Map<?, ?>) {
            Map<String, Object> m = Json.asMap(hit);
            Double vram = Json.dbl(m.get("vram"));
            if (vram != null) {
                return vram;
            }
            double sum = 0;
            int count = 0;
            for (Object v : m.values()) {
                if (v instanceof Number n) {
                    double d = n.doubleValue();
                    if (d >= 0 && d <= 1) {
                        sum += d;
                        count++;
                    }
                }
            }
            if (count > 0) {
                return sum / count;
            }
        }
        return null;
    }

    public static Double hitRate(List<Object> slots, List<Object> recent) {
        for (Object s : slots == null ? List.<Object>of() : slots) {
            Map<String, Object> slot = Json.asMap(s);
            if (Boolean.TRUE.equals(slot.get("is_processing"))) {
                Double v = hitValue(slot.get("hit"));
                if (v != null) {
                    return v;
                }
            }
        }
        for (Object r : recent == null ? List.<Object>of() : recent) {
            Double v = Json.dbl(Json.asMap(r).get("hit_rate"));
            if (v != null) {
                return v;
            }
        }
        return null;
    }

    /** The GPU the engine actually uses: by gpu_ids/gpus meta, else busiest. */
    public static Map<String, Object> primaryEngineGpu(Map<String, Object> hardware,
            Map<String, Object> engineMeta, Map<String, Object> hardwareStatic) {
        List<Object> gpus = Json.asList(hardware == null ? null : hardware.get("gpus"));
        if (gpus.isEmpty()) {
            return null;
        }
        List<Object> staticGpus = Json.asList(hardwareStatic == null ? null : hardwareStatic.get("gpus"));
        Map<Object, Object> busForIndex = new LinkedHashMap<>();
        for (Object g : staticGpus) {
            Map<String, Object> gm = Json.asMap(g);
            busForIndex.put(gm.get("index"), gm.get("bus"));
        }
        List<Integer> wantIdx = new ArrayList<>();
        if (engineMeta != null && !engineMeta.isEmpty()) {
            Object gpuIds = engineMeta.get("gpu_ids");
            if (gpuIds != null) {
                for (Object g : gpuIds instanceof List ? Json.asList(gpuIds) : List.of(gpuIds)) {
                    try {
                        wantIdx.add(Integer.parseInt(String.valueOf(g).strip()));
                    } catch (NumberFormatException e) {
                        // skip unparseable ids
                    }
                }
            }
            Object gpusField = engineMeta.get("gpus");
            if (gpusField instanceof String s && !s.strip().isEmpty()) {
                String bus = s.strip();
                for (Object g : staticGpus) {
                    Map<String, Object> gm = Json.asMap(g);
                    if (bus.equals(gm.get("bus"))) {
                        try {
                            wantIdx.add(Integer.parseInt(String.valueOf(gm.get("index")).strip()));
                        } catch (NumberFormatException e) {
                            // skip
                        }
                    }
                }
            } else if (gpusField instanceof List) {
                for (Object g : Json.asList(gpusField)) {
                    try {
                        wantIdx.add(Integer.parseInt(String.valueOf(g).strip()));
                    } catch (NumberFormatException e) {
                        // skip
                    }
                }
            }
        }
        if (!wantIdx.isEmpty()) {
            for (Object g : gpus) {
                Map<String, Object> gm = Json.asMap(g);
                try {
                    if (wantIdx.contains(Integer.parseInt(String.valueOf(gm.getOrDefault("index", -1)).strip()))) {
                        return gm;
                    }
                } catch (NumberFormatException e) {
                    continue;
                }
            }
        }
        Map<String, Object> best = null;
        double bestUtil = -1;
        for (Object g : gpus) {
            Map<String, Object> gm = Json.asMap(g);
            double util = nvlDbl(gm.get("util"));
            if (util > bestUtil) {
                bestUtil = util;
                best = gm;
            }
        }
        return best;
    }

    static double round1(double v) {
        return Math.round(v * 10.0) / 10.0;
    }

    static long nvlLong(Object v) {
        Long l = Json.toLong(v);
        return l == null ? 0 : l;
    }

    static double nvlDbl(Object v) {
        Double d = Json.dbl(v);
        return d == null ? 0 : d;
    }
}