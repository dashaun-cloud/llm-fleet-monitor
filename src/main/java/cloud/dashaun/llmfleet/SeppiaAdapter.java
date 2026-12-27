package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/** seppia adapter: Prometheus /metrics + /health + /v1/models. */
public class SeppiaAdapter {

    private final Fetcher fetcher;

    public SeppiaAdapter(Fetcher fetcher) {
        this.fetcher = fetcher;
    }

    public EngineState collect(Map<String, Object> cfg, double now) throws Exception {
        EngineState st = EngineState.fromConfig(cfg);
        st.type = "seppia";
        String base = LlamacppAdapter.stripSlash(Json.str(cfg.get("url"), ""));
        String text;
        try {
            text = (String) fetcher.get(base + "/metrics", 3, false);
        } catch (Exception e) {
            st.error = "unreachable: " + e;
            return st;
        }
        Map<String, List<PromParser.Sample>> m = PromParser.parse(text);
        st.online = true;

        // live rolling-window speeds, computed by the engine itself
        st.speed.prefillTokS = BasaltSupport.round1(PromParser.sum(m, "seppia_live_prefill_tok_s"));
        st.speed.decodeTokS = BasaltSupport.round1(PromParser.sum(m, "seppia_live_decode_tok_s"));

        // liveness + model identity
        try {
            Map<String, Object> h = Json.asMap(fetcher.get(base + "/health", 3, true));
            st.details.put("health", h);
            st.details.put("ready", Boolean.TRUE.equals(h.get("ready")));
            Double draining = PromParser.first(m, "seppia_server_draining");
            st.details.put("draining", draining != null && draining != 0);
        } catch (Exception e) {
            // health optional
        }
        try {
            Map<String, Object> mm = Json.asMap(fetcher.get(base + "/v1/models", 3, true));
            List<Object> data = Json.asList(mm.get("data"));
            if (!data.isEmpty()) {
                Map<String, Object> first = Json.asMap(data.get(0));
                st.model = Json.str(first.get("id"), "");
                st.maxCtx = Json.dbl(first.get("max_model_len"));
            }
        } catch (Exception e) {
            // models optional
        }

        // requests / batching
        st.requests.running = (int) sumLong(m, "seppia_requests_running");
        st.requests.waiting = (int) sumLong(m, "seppia_requests_waiting");
        st.requests.batchMax = PromParser.first(m, "seppia_batch_size_max");
        st.details.put("batch_current", PromParser.first(m, "seppia_batch_size_current"));

        // cumulative token totals
        st.totals.promptTokens = sumLong(m, "seppia_tokens_prompt_total");
        st.totals.generatedTokens = sumLong(m, "seppia_tokens_generated_total");

        // KV cache tiers
        Map<String, Double> caps = tierValues(m, "seppia_kv_cache_capacity_bytes");
        Map<String, Double> used = tierValues(m, "seppia_kv_cache_bytes");
        Map<String, Double> ratio = tierValues(m, "seppia_kv_cache_usage_ratio");
        Set<String> tiers = new TreeSet<>(caps.keySet());
        tiers.addAll(used.keySet());
        for (String t : tiers) {
            EngineState.KvTier tier = new EngineState.KvTier();
            tier.tier = t;
            tier.usedBytes = used.getOrDefault(t, 0.0);
            tier.capacityBytes = caps.getOrDefault(t, 0.0);
            tier.ratio = ratio.getOrDefault(t, 0.0);
            st.kv.add(tier);
        }

        // prefix cache
        double hits = PromParser.sum(m, "seppia_prefix_cache_hits_tokens_total");
        double queries = PromParser.sum(m, "seppia_prefix_cache_queries_tokens_total");
        st.details.put("prefix_hits_tokens", (long) hits);
        st.details.put("prefix_queries_tokens", (long) queries);
        st.details.put("prefix_hit_rate", queries > 0 ? hits / queries : null);

        // speculative decoding
        st.details.put("spec_accept_rate", PromParser.first(m, "seppia_spec_accept_rate"));
        st.details.put("spec_draft_tokens", sumLong(m, "seppia_spec_draft_tokens_total"));
        st.details.put("spec_accepted_tokens", sumLong(m, "seppia_spec_accepted_tokens_total"));

        // latency histograms (averages from sum/count)
        Double ttftSum = PromParser.first(m, "seppia_ttft_seconds_sum");
        Double ttftCnt = PromParser.first(m, "seppia_ttft_seconds_count");
        if (ttftSum != null && ttftCnt != null && ttftCnt != 0) {
            st.details.put("ttft_avg_s", ttftSum / ttftCnt);
            st.details.put("ttft_count", ttftCnt.longValue());
        }
        Double tpotSum = PromParser.first(m, "seppia_tpot_seconds_sum");
        Double tpotCnt = PromParser.first(m, "seppia_tpot_seconds_count");
        if (tpotSum != null && tpotCnt != null && tpotCnt != 0) {
            st.details.put("tpot_avg_ms", 1000.0 * tpotSum / tpotCnt);
            st.details.put("decode_tok_s_from_tpot", tpotSum > 0 ? tpotCnt / tpotSum : null);
        }

        // MoE expert cache
        st.details.put("moe_slots_live", PromParser.first(m, "seppia_moe_cache_slots_live"));
        st.details.put("moe_slots_max", PromParser.first(m, "seppia_moe_cache_slots_max"));

        // request counters
        st.details.put("requests_completed", sumLong(m, "seppia_requests_total"));
        st.details.put("requests_cancelled", sumLong(m, "seppia_requests_cancelled_total"));
        st.details.put("preemptions", sumLong(m, "seppia_preemptions_total"));

        // engine-reported GPU (device 0 of the engine's view)
        Map<String, Object> gpu = new LinkedHashMap<>();
        String[][] gpuKeys = {
                { "vram_used_bytes", "seppia_gpu_vram_used_bytes" },
                { "vram_total_bytes", "seppia_gpu_vram_total_bytes" },
                { "sm_util", "seppia_gpu_sm_utilization_ratio" },
                { "mem_util", "seppia_gpu_mem_utilization_ratio" },
                { "temp_c", "seppia_gpu_temp_celsius" },
                { "power_w", "seppia_gpu_power_watts" },
                { "power_limit_w", "seppia_gpu_power_limit_watts" },
        };
        for (String[] pair : gpuKeys) {
            Double v = PromParser.first(m, pair[1]);
            if (v != null) {
                gpu.put(pair[0], v);
            }
        }
        if (!gpu.isEmpty()) {
            st.details.put("engine_gpu", gpu);
        }

        List<String> gates = new ArrayList<>();
        for (PromParser.Sample s : m.getOrDefault("seppia_perf_gate_active", List.of())) {
            if (s.value() == 1 && s.labels().get("gate") != null) {
                gates.add(s.labels().get("gate"));
            }
        }
        if (!gates.isEmpty()) {
            st.details.put("perf_gates_active", new TreeSet<>(gates));
        }
        return st;
    }

    private static long sumLong(Map<String, List<PromParser.Sample>> m, String name) {
        return (long) Math.floor(PromParser.sum(m, name));
    }

    private static Map<String, Double> tierValues(Map<String, List<PromParser.Sample>> m, String name) {
        Map<String, Double> out = new LinkedHashMap<>();
        for (PromParser.Sample s : m.getOrDefault(name, List.of())) {
            String tier = s.labels().get("tier");
            if (tier != null) {
                out.put(tier, s.value());
            }
        }
        return out;
    }
}