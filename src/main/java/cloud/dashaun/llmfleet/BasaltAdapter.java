package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Basalt adapter (serve.server + basalt --serve). Strata serves the same
 * /metrics dialect; {@link #collectStrata} relabels the type so the header
 * says Strata.
 */
public class BasaltAdapter {

    private final Fetcher fetcher;

    public BasaltAdapter(Fetcher fetcher) {
        this.fetcher = fetcher;
    }

    public EngineState collect(Map<String, Object> cfg, double now) throws Exception {
        EngineState st = EngineState.fromConfig(cfg);
        st.type = "basalt";
        String base = LlamacppAdapter.stripSlash(Json.str(cfg.get("url"), ""));
        Map<String, String> headers = authHeaders(cfg);
        Map<String, Object> metrics;
        try {
            Object payload = fetcher.get(base + "/metrics", 3, true, headers);
            if (!BasaltSupport.isBasaltMetrics(payload)) {
                throw new IllegalArgumentException("not basalt JSON at /metrics");
            }
            metrics = Json.asMap(payload);
        } catch (Exception e) {
            st.error = "unreachable: " + e;
            return st;
        }
        st.online = true;
        try {
            st.details.put("health", fetcher.get(base + "/health", 3, true, headers));
        } catch (Exception e) {
            // health optional
        }

        Map<String, Object> eng = Json.asMap(metrics.get("engine"));
        Map<String, Object> live = Json.asMap(metrics.get("live"));
        Map<String, Object> health = Json.asMap(st.details.get("health"));
        String model = Json.str(eng.get("model"), "");
        if (model.isEmpty()) {
            model = Json.str(health.get("model"), "");
        }
        st.model = model;
        Double maxCtx = Json.dbl(eng.get("max_context"));
        if (maxCtx == null) {
            maxCtx = Json.dbl(eng.get("context"));
        }
        if (maxCtx == null) {
            maxCtx = Json.dbl(health.get("max_context"));
        }
        st.maxCtx = maxCtx;

        List<Object> slots = List.of();
        try {
            Object rawSlots = fetcher.get(base + "/slots", 3, true, headers);
            if (rawSlots instanceof List<?> l) {
                slots = new ArrayList<>(l);
            }
        } catch (Exception e) {
            // slots optional
        }

        List<Object> recent = Json.asList(metrics.get("requests"));
        BasaltSupport.Speed spd = BasaltSupport.basaltSpeed(live, slots, recent);
        st.speed.prefillTokS = spd.prefillTokS();
        st.speed.decodeTokS = spd.decodeTokS();

        String state = Json.str(live.get("state"), "").toLowerCase();
        boolean busy = state.equals("generating") || state.equals("reading");
        Map<String, Object> slotStat = Json.asMap(live.get("slots"));
        if (slotStat.containsKey("active") || slotStat.containsKey("queue_depth")) {
            Object running = slotStat.get("active");
            if (running == null) {
                running = eng.getOrDefault("running", 0);
            }
            st.requests.running = (int) BasaltSupport.nvlLong(running);
            long depth = BasaltSupport.nvlLong(slotStat.get("queue_depth"));
            st.requests.waiting = (int) Math.max(0, depth - st.requests.running);
            st.requests.batchMax = Json.dbl(slotStat.get("total"));
        } else {
            // Strata has no live.slots sub-dict: one request at a time,
            // live.state says busy, live.queued counts the waiters.
            st.requests.running = busy ? 1 : (int) BasaltSupport.nvlLong(eng.get("running"));
            st.requests.waiting = (int) BasaltSupport.nvlLong(live.get("queued"));
        }

        Map<String, Object> totals = Json.asMap(metrics.get("totals"));
        // Basalt names these prompt/written; Strata prompt_tokens/output_tokens.
        Object promptTot = totals.get("prompt") != null ? totals.get("prompt") : totals.get("prompt_tokens");
        Object writtenTot = totals.get("written") != null ? totals.get("written") : totals.get("output_tokens");
        if (promptTot != null) {
            st.totals.promptTokens = BasaltSupport.nvlLong(promptTot);
        }
        if (writtenTot != null) {
            st.totals.generatedTokens = BasaltSupport.nvlLong(writtenTot);
        }

        Map<String, Object> kv = Json.asMap(live.get("kv"));
        Double capTok = Json.dbl(kv.get("capacity_tokens"));
        Double usedTok = Json.dbl(kv.get("used_tokens"));
        // live.kv counts in-flight requests and reads 0 while idle; the slot
        // list keeps the resident context, so the meter never drops to zero
        double slotCtx = 0;
        for (Object o : slots) {
            slotCtx = Math.max(slotCtx, BasaltSupport.nvlLong(Json.asMap(o).get("ctx_used")));
        }
        if (usedTok == null || usedTok < slotCtx) {
            usedTok = slotCtx;
        }
        if (capTok != null && capTok > 0) {
            EngineState.KvTier tier = new EngineState.KvTier();
            tier.tier = "kv";
            tier.ratio = (usedTok == null ? 0 : usedTok) / capTok;
            st.kv = List.of(tier);
            Map<String, Object> kvTokens = new LinkedHashMap<>();
            kvTokens.put("used", usedTok);
            kvTokens.put("capacity", capTok);
            st.details.put("kv_tokens", kvTokens);
        } else if (!slots.isEmpty()) {
            // Strata carries no live.kv. Its llama-style /slots list has the
            // context: the slot's prompt, plus generated tokens while busy.
            Map<String, Object> s0 = Json.asMap(slots.get(0));
            Double cap = Json.dbl(s0.get("n_ctx"));
            if (cap == null) {
                cap = st.maxCtx;
            }
            long used = BasaltSupport.nvlLong(s0.get("n_prompt_tokens"));
            if (busy) {
                used += BasaltSupport.nvlLong(live.get("generated"));
            }
            if (cap != null && cap > 0) {
                EngineState.KvTier tier = new EngineState.KvTier();
                tier.tier = "kv";
                tier.ratio = Math.min(1.0, (double) used / cap);
                st.kv = List.of(tier);
                Map<String, Object> kvTokens = new LinkedHashMap<>();
                kvTokens.put("used", used);
                kvTokens.put("capacity", cap);
                st.details.put("kv_tokens", kvTokens);
            }
        }

        Map<String, Object> d = st.details;
        d.put("live", live);
        d.put("engine", eng);
        Map<String, Object> hw = new LinkedHashMap<>(Json.asMap(metrics.get("hardware")));
        if (Json.asList(hw.get("gpus")).isEmpty() && hw.get("gpu_util") != null) {
            // Strata reports one GPU under flat gpu_* keys; the display layer
            // and charts read the Basalt-style gpus list.
            Map<String, Object> static0 = Json.asMap(metrics.get("hardware_static"));
            Map<String, Object> gpu0 = new LinkedHashMap<>();
            gpu0.put("index", 0);
            gpu0.put("name", static0.get("gpu_name"));
            gpu0.put("util", hw.get("gpu_util"));
            gpu0.put("mem_used", hw.get("gpu_mem_used"));
            gpu0.put("mem_total", hw.get("gpu_mem_total"));
            gpu0.put("temp", hw.get("gpu_temp"));
            gpu0.put("power", hw.get("gpu_power"));
            gpu0.put("pcie_rx_mb", hw.get("gpu_pcie_rx_mb"));
            gpu0.put("pcie_tx_mb", hw.get("gpu_pcie_tx_mb"));
            hw.put("gpus", List.of(gpu0));
        }
        d.put("hardware", hw);
        d.put("totals_extra", totals);
        Object conversation = metrics.get("conversation");
        if (conversation == null || (conversation instanceof Map<?, ?> cm && cm.isEmpty())) {
            conversation = metrics.get("conversation_cache");
        }
        d.put("conversation", conversation);
        d.put("best", metrics.get("best"));
        if (eng.get("expert_slots") != null) {
            d.put("expert_slots", eng.get("expert_slots"));
            d.put("expert_cache_mib", eng.get("expert_cache_mib"));
            d.put("expert_total", eng.get("expert_total"));
        }
        if (!recent.isEmpty()) {
            List<Object> rows = new ArrayList<>();
            for (Object r : recent.subList(0, Math.min(24, recent.size()))) {
                Map<String, Object> row = new LinkedHashMap<>(Json.asMap(r));
                // Strata names TTFT first_engine_token_s; the table reads ttft_s.
                if (row.get("ttft_s") == null && row.get("first_engine_token_s") != null) {
                    row.put("ttft_s", row.get("first_engine_token_s"));
                }
                rows.add(row);
            }
            d.put("recent_requests", rows);
        }
        d.put("slots", slots);
        d.put("hardware_static", metrics.get("hardware_static"));
        d.put("experts_map", metrics.get("experts_map"));
        Map<String, Object> speedMeta = new LinkedHashMap<>();
        speedMeta.put("decode_live", spd.decodeLive());
        speedMeta.put("prefill_live", spd.prefillLive());
        d.put("speed_meta", speedMeta);
        d.put("status", BasaltSupport.basaltStatus(live, slots));
        d.put("hit_rate", BasaltSupport.hitRate(slots, recent));
        Map<String, Object> liveReq = new LinkedHashMap<>();
        liveReq.put("state", live.get("state"));
        liveReq.put("elapsed_s", live.get("elapsed_s"));
        liveReq.put("generated", live.get("generated"));
        liveReq.put("tok_s", live.get("tok_s"));
        d.put("live_req", liveReq);
        return st;
    }

    /** Strata serves Basalt's /metrics dialect; its own type so the header labels it Strata. */
    public EngineState collectStrata(Map<String, Object> cfg, double now) throws Exception {
        Map<String, Object> asBasalt = new LinkedHashMap<>(cfg);
        asBasalt.put("type", "basalt");
        EngineState st = collect(asBasalt, now);
        st.type = "strata";
        return st;
    }

    private static Map<String, String> authHeaders(Map<String, Object> cfg) {
        String key = Json.str(cfg.get("api_key"), "").strip();
        if (key.isEmpty()) {
            return Map.of();
        }
        return Map.of("Authorization", "Bearer " + key);
    }
}