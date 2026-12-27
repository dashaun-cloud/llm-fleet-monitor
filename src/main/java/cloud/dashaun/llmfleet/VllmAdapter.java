package cloud.dashaun.llmfleet;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * vLLM adapter: OpenAI-compatible /v1/models + Prometheus /metrics (vllm:*
 * names) + optional /health. An engine may carry an "api_key"; when present
 * it is sent as a Bearer token so keyed deployments (zephyrus) answer.
 */
public class VllmAdapter {

    private final Fetcher fetcher;

    public VllmAdapter(Fetcher fetcher) {
        this.fetcher = fetcher;
    }

    public EngineState collect(Map<String, Object> cfg, double now) throws Exception {
        EngineState st = EngineState.fromConfig(cfg);
        st.type = "vllm";
        String base = LlamacppAdapter.stripSlash(Json.str(cfg.get("url"), ""));
        Map<String, String> headers = authHeaders(cfg);

        String text;
        try {
            text = (String) fetcher.get(base + "/metrics", 3, false, headers);
        } catch (Exception e) {
            st.error = "unreachable: " + e;
            return st;
        }
        Map<String, List<PromParser.Sample>> m = PromParser.parse(text);
        st.online = true;

        // model identity + context from the OpenAI models endpoint
        try {
            Map<String, Object> mm = Json.asMap(fetcher.get(base + "/v1/models", 3, true, headers));
            List<Object> data = Json.asList(mm.get("data"));
            if (!data.isEmpty()) {
                Map<String, Object> first = Json.asMap(data.get(0));
                st.model = Json.str(first.get("id"), "");
                st.maxCtx = Json.dbl(first.get("max_model_len"));
            }
        } catch (Exception e) {
            // models optional
        }

        try {
            Map<String, Object> h = Json.asMap(fetcher.get(base + "/health", 2, true, headers));
            st.details.put("health", h);
        } catch (Exception e) {
            // health optional
        }

        // requests / batching
        st.requests.running = (int) sumLong(m, "vllm:num_requests_running");
        st.requests.waiting = (int) sumLong(m, "vllm:num_requests_waiting");

        // cumulative token totals
        st.totals.promptTokens = sumLong(m, "vllm:prompt_tokens_total");
        st.totals.generatedTokens = sumLong(m, "vllm:generation_tokens_total");

        // KV cache utilisation (vLLM reports a 0..1 percentage, no byte totals)
        Double kvPerc = PromParser.first(m, "vllm:kv_cache_usage_perc");
        if (kvPerc != null) {
            EngineState.KvTier tier = new EngineState.KvTier();
            tier.tier = "kv";
            tier.ratio = Math.max(0.0, Math.min(1.0, kvPerc));
            st.kv = List.of(tier);
            // cache_config_info carries the pool size in tokens; the usage
            // percentage times it gives live context tokens
            Double kvSize = null;
            for (PromParser.Sample s : m.getOrDefault("vllm:cache_config_info", List.of())) {
                Double v = Json.dbl(s.labels().get("kv_cache_size_tokens"));
                if (v != null && v > 0) {
                    kvSize = v;
                    break;
                }
            }
            if (kvSize != null) {
                Map<String, Object> kvTokens = new LinkedHashMap<>();
                kvTokens.put("used", BasaltSupport.round1(kvPerc * kvSize));
                kvTokens.put("capacity", st.maxCtx != null && st.maxCtx > 0 ? st.maxCtx : kvSize);
                st.details.put("kv_tokens", kvTokens);
            }
        }

        // prefix cache
        double hits = PromParser.sum(m, "vllm:prefix_cache_hits_total");
        double queries = PromParser.sum(m, "vllm:prefix_cache_queries_total");
        st.details.put("prefix_hits_tokens", (long) hits);
        st.details.put("prefix_queries_tokens", (long) queries);
        st.details.put("prefix_hit_rate", queries > 0 ? hits / queries : null);

        // speculative decoding
        double draft = PromParser.sum(m, "vllm:spec_decode_num_draft_tokens_total");
        double accepted = PromParser.sum(m, "vllm:spec_decode_num_accepted_tokens_total");
        st.details.put("spec_draft_tokens", (long) draft);
        st.details.put("spec_accepted_tokens", (long) accepted);
        st.details.put("spec_accept_rate", draft > 0 ? accepted / draft : null);

        // latency averages from sum/count histograms
        Double ttftSum = PromParser.first(m, "vllm:time_to_first_token_seconds_sum");
        Double ttftCnt = PromParser.first(m, "vllm:time_to_first_token_seconds_count");
        if (ttftSum != null && ttftCnt != null && ttftCnt != 0) {
            st.details.put("ttft_avg_s", ttftSum / ttftCnt);
            st.details.put("ttft_count", ttftCnt.longValue());
        }
        Double tpotSum = PromParser.first(m, "vllm:time_per_output_token_seconds_sum");
        Double tpotCnt = PromParser.first(m, "vllm:time_per_output_token_seconds_count");
        if (tpotSum != null && tpotCnt != null && tpotCnt != 0) {
            st.details.put("tpot_avg_ms", 1000.0 * tpotSum / tpotCnt);
            st.speed.decodeTokS = BasaltSupport.round1(tpotCnt / tpotSum);
        }

        // preemptions
        st.details.put("preemptions", sumLong(m, "vllm:num_preemptions_total"));

        Map<String, Object> d = st.details;
        d.put("model_name", st.model);
        return st;
    }

    private static Map<String, String> authHeaders(Map<String, Object> cfg) {
        String key = Json.str(cfg.get("api_key"), "").strip();
        if (key.isEmpty()) {
            return Map.of();
        }
        return Map.of("Authorization", "Bearer " + key);
    }

    private static long sumLong(Map<String, List<PromParser.Sample>> m, String name) {
        return (long) Math.floor(PromParser.sum(m, name));
    }
}
