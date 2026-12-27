package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Flattens engine + host readings for the dashboard (Python
 * {@code build_display}) and produces one SQLite sample row (Python
 * {@code history_row}).
 */
public final class Display {

    public static final Map<String, String> ENGINE_LABELS = Map.of(
            "basalt", "Basalt", "strata", "Strata",
            "seppia", "Seppia", "llamacpp", "llama.cpp");

    private Display() {
    }

    /** One history sample row plus the per-drive rates that went with it. */
    public record HistoryRow(Object[] values, List<Map<String, Object>> drives) {
    }

    public static Map<String, Object> buildDisplay(EngineState engine,
            List<Map<String, Object>> gpuRows, Map<String, Object> system) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("app_version", LlmFleetMonitorApplication.VERSION);
        out.put("model", "");
        out.put("status", "offline");
        out.put("decode_tok_s", null);
        out.put("prefill_tok_s", null);
        out.put("engine_name", "");
        out.put("engine_type", "");
        out.put("context_used", null);
        out.put("context_cap", null);
        out.put("queue", 0);
        out.put("gpu", new LinkedHashMap<String, Object>());
        out.put("experts_slots", null);
        out.put("experts_gib", null);
        out.put("hit_rate", null);
        out.put("cpu_pct", system == null ? null : system.get("cpu"));
        out.put("drives", system == null || system.get("drives") == null
                ? List.of() : system.get("drives"));
        out.put("ram_gib", null);
        out.put("ram_total_gib", null);
        out.put("cores", null);
        out.put("threads", null);
        out.put("pcie_mb_s", null);
        out.put("recent_requests", List.of());
        out.put("decode_live", false);
        out.put("prefill_live", false);
        out.put("experts_map", null);
        out.put("live_req", null);
        out.put("streams", List.of());
        out.put("streams_exposed", false);
        out.put("active_streams", null);
        out.put("streams_note", null);
        if (engine == null || !engine.online) {
            return out;
        }
        out.put("model", engine.model == null ? "" : engine.model);
        Map<String, Object> details = engine.details;
        String det = engine.type != null && !engine.type.isEmpty()
                ? engine.type
                : str(details.get("detected"), "");
        out.put("engine_type", det);
        out.put("engine_name", ENGINE_LABELS.getOrDefault(det,
                !det.isEmpty() ? det : str(engine.name, "")));
        EngineState.Speed sp = engine.speed;
        out.put("decode_tok_s", sp.decodeTokS != null ? (double) Math.round(sp.decodeTokS) : null);
        out.put("prefill_tok_s", sp.prefillTokS);
        out.put("queue", engine.requests.waiting == null ? 0 : engine.requests.waiting);
        Map<String, Object> meta = Json.asMap(details.get("speed_meta"));
        out.put("decode_live", Boolean.TRUE.equals(meta.get("decode_live")));
        out.put("prefill_live", Boolean.TRUE.equals(meta.get("prefill_live")));
        out.put("experts_map", details.get("experts_map"));
        String status = str(details.get("status"), "");
        if (status.isEmpty()) {
            if (engine.requests.running > 0) {
                status = Boolean.TRUE.equals(meta.get("decode_live")) ? "generating"
                        : (Boolean.TRUE.equals(meta.get("prefill_live")) ? "thinking" : "busy");
            } else {
                status = "idle";
            }
        }
        out.put("status", status);
        out.put("hit_rate", details.get("hit_rate"));
        out.put("recent_requests", details.get("recent_requests") == null
                ? List.of() : details.get("recent_requests"));
        out.put("live_req", details.get("live_req"));
        Map<String, Object> kt = Json.asMap(details.get("kv_tokens"));
        out.put("context_used", kt.get("used"));
        Object cap = kt.get("capacity");
        out.put("context_cap", cap != null ? cap : engine.maxCtx);
        Map<String, Object> eng = Json.asMap(details.get("engine"));
        if (eng.get("expert_slots") != null) {
            out.put("experts_slots", eng.get("expert_slots"));
            Object mib = eng.get("expert_cache_mib") != null
                    ? eng.get("expert_cache_mib") : eng.get("expert_cache_primary_mib");
            if (mib != null) {
                Double m = Json.dbl(mib);
                out.put("experts_gib", m == null ? null : round(m / 1024.0, 1));
            }
        }
        Map<String, Object> hw = Json.asMap(details.get("hardware"));
        Map<String, Object> hs = Json.asMap(details.get("hardware_static"));
        out.put("cores", hs.get("cores"));
        out.put("threads", hs.get("threads"));
        if (hw.get("cpu") != null) {
            out.put("cpu_pct", hw.get("cpu"));
        }
        Double ramUsed = Json.dbl(hw.get("ram_used"));
        if (ramUsed != null) {
            out.put("ram_gib", round(ramUsed / 1073741824.0, 1));
        }
        Double ramTotal = Json.dbl(hw.get("ram_total"));
        if (ramTotal != null) {
            out.put("ram_total_gib", round(ramTotal / 1073741824.0, 1));
        }
        Map<String, Object> eg = BasaltSupport.primaryEngineGpu(hw, eng, hs);
        Map<String, Object> g = displayGpu(eg);
        out.put("gpu", g);
        Double rx = Json.dbl(g.get("pcie_rx_mb"));
        Double tx = Json.dbl(g.get("pcie_tx_mb"));
        if (rx != null || tx != null) {
            out.put("pcie_mb_s", round((rx == null ? 0 : rx) + (tx == null ? 0 : tx), 1));
        }
        Double gUtil = Json.dbl(g.get("util"));
        if ((gUtil == null || gUtil == 0) && gpuRows != null && !gpuRows.isEmpty()) {
            Map<String, Object> busy = null;
            double best = -1;
            for (Map<String, Object> r : gpuRows) {
                if (r.containsKey("error")) {
                    continue;
                }
                double u = BasaltSupport.nvlDbl(r.get("util_pct"));
                if (u > best) {
                    best = u;
                    busy = r;
                }
            }
            if (busy != null) {
                Map<String, Object> fb = new LinkedHashMap<>();
                fb.put("util", busy.get("util_pct"));
                fb.put("temp", busy.get("temp_c"));
                fb.put("power", busy.get("power_w"));
                fb.put("mem_gib", BasaltSupport.nvlDbl(busy.get("mem_used_mib")) / 1024.0);
                fb.put("mem_total_gib", BasaltSupport.nvlDbl(busy.get("mem_total_mib")) / 1024.0);
                out.put("gpu", fb);
            }
        }
        String etype = engine.type != null && !engine.type.isEmpty()
                ? engine.type : str(details.get("detected"), "");
        if (etype.equals("llamacpp")) {
            List<Object> slots = Json.asList(details.get("slots"));
            List<Map<String, Object>> active = new ArrayList<>();
            for (Object s : slots) {
                Map<String, Object> sm = Json.asMap(s);
                if (Boolean.TRUE.equals(sm.get("is_processing"))) {
                    active.add(sm);
                }
            }
            if (!active.isEmpty()) {
                Map<String, Object> s = active.get(0);
                out.put("status", "decode".equals(s.get("phase")) ? "generating" : "thinking");
                long used = 0;
                for (Map<String, Object> a : active) {
                    used = Math.max(used, LlamacppAdapter.slotContextTokens(a));
                }
                out.put("context_used", used);
                Double nctx = Json.dbl(s.get("n_ctx"));
                out.put("context_cap", nctx != null && nctx > 0 ? nctx : engine.maxCtx);
            } else {
                // idle: hold the last measured speeds so the readouts dim
                // instead of dropping to white 0 (Basalt behaves the same).
                EngineState.Speed last = engine.lastSpeed;
                Double dec = (Double) out.get("decode_tok_s");
                if ((dec == null || dec == 0) && last != null && last.decodeTokS != null) {
                    out.put("decode_tok_s", (double) Math.round(last.decodeTokS));
                }
                Double pre = Json.dbl(out.get("prefill_tok_s"));
                if ((pre == null || pre == 0) && last != null && last.prefillTokS != null) {
                    out.put("prefill_tok_s", last.prefillTokS);
                }
            }
            String model = String.valueOf(out.get("model"));
            if (!model.isEmpty()) {
                out.put("model", basename(model.replaceAll("/+$", "")));
            }
        } else if (etype.equals("seppia")) {
            out.put("status", engine.requests.running > 0 ? "busy" : "idle");
            if (details.get("prefix_hit_rate") != null) {
                out.put("hit_rate", details.get("prefix_hit_rate"));
            }
            if (engine.maxCtx != null && engine.maxCtx != 0) {
                out.put("context_cap", engine.maxCtx);
            }
        }
        applyStreamInfo(out, engine, etype, details);
        String model = String.valueOf(out.get("model"));
        if (model.length() > 44) {
            out.put("model", model.substring(0, 41) + "\u2026");
        }
        return out;
    }

    /**
     * Per-stream context rows when the engine exposes them (slots for
     * basalt/strata/llama.cpp); otherwise the active stream count and
     * aggregate context meter, with a note explaining what is missing.
     */
    private static void applyStreamInfo(Map<String, Object> out, EngineState engine,
            String etype, Map<String, Object> details) {
        List<Map<String, Object>> streams = new ArrayList<>();
        boolean exposed = false;
        Integer activeStreams = null;
        String note = null;
        Double fallbackCap = Json.dbl(out.get("context_cap"));
        if (etype.equals("basalt") || etype.equals("strata") || etype.equals("llamacpp")) {
            exposed = true;
            List<Object> slots = Json.asList(details.get("slots"));
            int idx = 0;
            int activeCount = 0;
            for (Object o : slots) {
                Map<String, Object> sm = Json.asMap(o);
                boolean active;
                String status;
                long used;
                Double tokS;
                if (etype.equals("llamacpp")) {
                    active = Boolean.TRUE.equals(sm.get("is_processing"));
                    String phase = Json.str(sm.get("phase"), "");
                    status = active ? ("decode".equals(phase) ? "generating" : "reading") : "idle";
                    used = LlamacppAdapter.slotContextTokens(sm);
                    tokS = Json.dbl(sm.get("decode_tok_s"));
                } else {
                    String state = Json.str(sm.get("state"), "").strip().toLowerCase();
                    active = Boolean.TRUE.equals(sm.get("is_processing"))
                            || state.equals("generating") || state.equals("reading")
                            || state.equals("decoding") || state.equals("prefill");
                    status = active
                            ? (state.equals("reading") || state.equals("prefill") ? "reading" : "generating")
                            : "idle";
                    Double cu = Json.dbl(sm.get("ctx_used"));
                    used = cu != null ? cu.longValue() : LlamacppAdapter.slotContextTokens(sm);
                    tokS = Json.dbl(sm.get("tok_s"));
                    if (tokS == null) {
                        tokS = Json.dbl(sm.get("decode_tok_s"));
                    }
                }
                Double cap = Json.dbl(sm.get("n_ctx"));
                if (cap == null || cap <= 0) {
                    cap = fallbackCap;
                }
                Map<String, Object> row = new LinkedHashMap<>();
                Object sid = sm.get("id");
                row.put("id", sid != null ? String.valueOf(sid) : String.valueOf(idx));
                row.put("active", active);
                row.put("status", status);
                row.put("used", used);
                row.put("cap", cap);
                row.put("tok_s", tokS);
                row.put("pct", cap != null && cap > 0
                        ? Math.max(0.0, Math.min(1.0, used / cap)) : null);
                streams.add(row);
                if (active) {
                    activeCount++;
                }
                idx++;
            }
            if (streams.isEmpty()) {
                activeStreams = engine.requests.running;
                note = "No context slots reported by this engine.";
            } else {
                activeStreams = activeCount;
            }
        } else if (etype.equals("ollama")) {
            activeStreams = null;
            note = "Ollama does not expose active streams or used context.";
        } else {
            activeStreams = engine.requests.running;
            if (etype.equals("vllm")) {
                note = "vLLM reports aggregate KV usage, not per-stream context.";
            } else if (etype.equals("tensorfold")) {
                note = "Tensorfold reports aggregate KV usage, not per-stream context.";
            } else {
                note = "This engine reports aggregate context only.";
            }
        }
        out.put("streams", streams);
        out.put("streams_exposed", exposed);
        out.put("active_streams", activeStreams);
        out.put("streams_note", note);
    }

    /** One SQLite sample row from the current poll, in HIST_COLS order. */
    public static HistoryRow historyRow(EngineState engine,
            List<Map<String, Object>> gpuRows, Map<String, Object> system) {
        Double decode = null;
        Double prefill = null;
        if (engine != null) {
            decode = engine.speed.decodeTokS;
            prefill = engine.speed.prefillTokS;
            if (BasaltSupport.engineIsBasalt(engine)) {
                // Charts: only live prefill samples (like Basalt hist), not
                // idle "last read" held values.
                Map<String, Object> meta = Json.asMap(engine.details.get("speed_meta"));
                if (!Boolean.TRUE.equals(meta.get("decode_live"))) {
                    decode = engine.online ? 0.0 : null;
                }
                if (!Boolean.TRUE.equals(meta.get("prefill_live"))) {
                    // Basalt's own chart plots idle ticks as 0 (flat baseline).
                    prefill = engine.online ? 0.0 : null;
                } else if (prefill != null && prefill > BasaltSupport.PREFILL_HIST_CAP) {
                    prefill = BasaltSupport.PREFILL_HIST_CAP;
                }
            }
        }
        Map<String, Object> disp = buildDisplay(engine, gpuRows, system);
        Map<String, Object> gpu = Json.asMap(disp.get("gpu"));
        Double hit = Json.dbl(disp.get("hit_rate"));
        Object ctxUsed = disp.get("context_used");
        if (ctxUsed == null && engine != null) {
            ctxUsed = Json.asMap(engine.details.get("kv_tokens")).get("used");
        }
        List<Object> drives = system == null ? List.of() : Json.asList(system.get("drives"));
        Double diskR = driveSum(drives, "r");
        Double diskW = driveSum(drives, "w");
        Object[] values = new Object[] {
                decode, prefill,
                g(gpuRows, 0, "util_pct"), g(gpuRows, 0, "mem_used_mib"),
                g(gpuRows, 0, "temp_c"), g(gpuRows, 0, "power_w"),
                g(gpuRows, 1, "util_pct"), g(gpuRows, 1, "mem_used_mib"),
                g(gpuRows, 1, "temp_c"), g(gpuRows, 1, "power_w"),
                disp.get("cpu_pct"), diskR, diskW,
                ctxUsed, disp.get("pcie_mb_s"),
                gpu.get("util"), gpu.get("temp"), gpu.get("power"),
                hit != null ? hit * 100.0 : null,
                disp.get("ram_gib"),
        };
        List<Map<String, Object>> driveRows = new ArrayList<>();
        for (Object d : drives) {
            driveRows.add(Json.asMap(d));
        }
        return new HistoryRow(values, driveRows);
    }

    private static Double driveSum(List<Object> drives, String rw) {
        double sum = 0;
        boolean any = false;
        for (Object d : drives) {
            Double v = Json.dbl(Json.asMap(d).get(rw));
            if (v != null) {
                sum += v;
                any = true;
            }
        }
        return any ? sum : null;
    }

    private static Object g(List<Map<String, Object>> gpuRows, int i, String key) {
        if (gpuRows == null || i >= gpuRows.size()) {
            return null;
        }
        Map<String, Object> row = gpuRows.get(i);
        if (row == null || row.containsKey("error")) {
            return null;
        }
        return row.get(key);
    }

    private static Map<String, Object> displayGpu(Map<String, Object> eg) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (eg == null || eg.isEmpty()) {
            return out;
        }
        Double mem = Json.dbl(eg.get("mem_used"));
        Double memTotal = Json.dbl(eg.get("mem_total"));
        out.put("util", eg.get("util"));
        out.put("temp", eg.get("temp"));
        out.put("power", eg.get("power"));
        out.put("mem_gib", mem != null && mem != 0 ? mem / 1073741824.0 : null);
        out.put("mem_total_gib", memTotal != null && memTotal != 0 ? memTotal / 1073741824.0 : null);
        out.put("pcie_rx_mb", eg.get("pcie_rx_mb"));
        out.put("pcie_tx_mb", eg.get("pcie_tx_mb"));
        out.put("index", eg.get("index"));
        return out;
    }

    static String basename(String path) {
        int i = path.lastIndexOf('/');
        return i >= 0 ? path.substring(i + 1) : path;
    }

    static double round(double v, int decimals) {
        double f = Math.pow(10, decimals);
        return Math.round(v * f) / f;
    }

    private static String str(Object v, String def) {
        return v == null ? def : String.valueOf(v);
    }
}