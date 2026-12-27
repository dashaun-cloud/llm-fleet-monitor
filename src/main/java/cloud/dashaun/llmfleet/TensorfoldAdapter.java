package cloud.dashaun.llmfleet;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Tensorfold (EXL3) adapter for the DGX Spark pairs: /health + OpenAI
 * /v1/models + Prometheus /metrics under the tensorfold:* namespace. Live
 * speeds come from health.live; cumulative rates from the request histograms.
 */
public class TensorfoldAdapter {

    // the usage gauge flickers between the resident cache, a partial low
    // reading and 0 between decode bursts; the last live reading is held
    // for this long before a quiet stretch empties it, and a low reading
    // only replaces the held value once it persists this long
    private static final double KV_HOLD_S = 15;
    private static final double KV_RESYNC_S = 20;

    private final Fetcher fetcher;
    private double lastKvUsed = 0;
    private double lastKvAt = 0;

    public TensorfoldAdapter(Fetcher fetcher) {
        this.fetcher = fetcher;
    }

    public EngineState collect(Map<String, Object> cfg, double now) throws Exception {
        EngineState st = EngineState.fromConfig(cfg);
        st.type = "tensorfold";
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

        // health carries model identity, memory, and live speeds
        Map<String, Object> health = Map.of();
        try {
            health = Json.asMap(fetcher.get(base + "/health", 2, true));
            st.details.put("health", health);
        } catch (Exception e) {
            // health optional
        }
        st.model = Json.str(health.get("model"), "");
        Map<String, Object> live = Json.asMap(health.get("live"));
        Double liveDec = Json.dbl(live.get("decode_tokens_per_second"));
        Double livePre = Json.dbl(live.get("prefill_tokens_per_second"));

        // model identity + context from the OpenAI models endpoint as fallback
        try {
            Map<String, Object> mm = Json.asMap(fetcher.get(base + "/v1/models", 2, true));
            List<Object> data = Json.asList(mm.get("data"));
            if (!data.isEmpty()) {
                Map<String, Object> first = Json.asMap(data.get(0));
                if (st.model.isEmpty()) {
                    st.model = Json.str(first.get("id"), "");
                }
                Double mc = Json.dbl(first.get("max_model_len"));
                if (mc == null) {
                    mc = Json.dbl(Json.asMap(first.get("meta")).get("n_ctx"));
                }
                st.maxCtx = mc;
            }
        } catch (Exception e) {
            // models optional
        }

        // requests / batching
        st.requests.running = (int) sumLong(m, "tensorfold:requests_running");
        st.requests.waiting = (int) sumLong(m, "tensorfold:requests_waiting");
        // TensorFold 1.4.2 keeps the requests_running and requests_waiting
        // gauges at 0 through a decode burst while /health live.connections
        // tracks the open streams, so fall back to health when the gauges
        // read quiet.
        Double liveConn = Json.dbl(live.get("connections"));
        Double liveWait = Json.dbl(live.get("waiting"));
        if (st.requests.running == 0 && liveConn != null && liveConn > 0) {
            st.requests.running = liveConn.intValue();
        }
        if ((st.requests.waiting == null || st.requests.waiting == 0)
                && liveWait != null && liveWait > 0) {
            st.requests.waiting = liveWait.intValue();
        }
        st.details.put("generation_tokens_running", sumLong(m, "tensorfold:generation_tokens_running"));
        st.details.put("lanes", PromParser.first(m, "tensorfold:lanes"));

        // cumulative token totals
        st.totals.promptTokens = sumLong(m, "tensorfold:prompt_tokens_total");
        st.totals.generatedTokens = sumLong(m, "tensorfold:generation_tokens_total");

        // speeds: live from health, else cumulative request histograms
        double promptTokSum = PromParser.sum(m, "tensorfold:request_prompt_tokens_sum");
        double prefillSecSum = PromParser.sum(m, "tensorfold:request_prefill_seconds_sum");
        double decodeSecSum = PromParser.sum(m, "tensorfold:request_decode_seconds_sum");
        // health.live reports the instantaneous rate, 0.0 while idle; only a
        // missing key falls back to the cumulative request histograms
        Double pre = livePre != null ? livePre
                : (prefillSecSum > 0 && promptTokSum > 0 ? promptTokSum / prefillSecSum : null);
        Double dec = liveDec != null ? liveDec
                : (decodeSecSum > 0 && st.totals.generatedTokens != null && st.totals.generatedTokens > 0
                        ? st.totals.generatedTokens / decodeSecSum : null);
        st.speed.prefillTokS = pre != null ? BasaltSupport.round1(pre) : null;
        st.speed.decodeTokS = dec != null ? BasaltSupport.round1(dec) : null;
        Map<String, Object> sm = new LinkedHashMap<>();
        sm.put("decode_live", dec != null && dec > 0);
        sm.put("prefill_live", pre != null && pre > 0);
        st.details.put("speed_meta", sm);

        // KV cache utilisation
        Double kvPerc = PromParser.first(m, "tensorfold:kv_cache_usage_perc");
        if (kvPerc == null) {
            kvPerc = PromParser.first(m, "tensorfold:kv_cache_usage_ratio");
        }
        if (kvPerc != null) {
            if (kvPerc > 0 && st.maxCtx != null && st.maxCtx > 0) {
                double used = kvPerc * st.maxCtx;
                if (used >= lastKvUsed || now - lastKvAt > KV_RESYNC_S) {
                    lastKvUsed = used;
                }
                lastKvAt = now;
            } else if (lastKvUsed > 0 && now - lastKvAt > KV_HOLD_S) {
                lastKvUsed = 0;
            }
            EngineState.KvTier tier = new EngineState.KvTier();
            tier.tier = "kv";
            tier.ratio = st.maxCtx != null && st.maxCtx > 0
                    ? Math.max(0.0, Math.min(1.0, lastKvUsed / st.maxCtx))
                    : Math.max(0.0, Math.min(1.0, kvPerc));
            st.kv = List.of(tier);
            // the usage ratio is tokens-in-cache over the stream's context
            // window, so multiplying back gives live context tokens
            if (st.maxCtx != null && st.maxCtx > 0) {
                Map<String, Object> kvTokens = new LinkedHashMap<>();
                kvTokens.put("used", BasaltSupport.round1(lastKvUsed));
                kvTokens.put("capacity", st.maxCtx);
                st.details.put("kv_tokens", kvTokens);
            }
        }

        // prefix cache
        double hits = PromParser.sum(m, "tensorfold:prefix_cache_hits_total");
        double queries = PromParser.sum(m, "tensorfold:prefix_cache_queries_total");
        st.details.put("prefix_hits_tokens", (long) hits);
        st.details.put("prefix_queries_tokens", (long) queries);
        st.details.put("prefix_hit_rate", queries > 0 ? hits / queries : null);
        st.details.put("prompt_tokens_cached", sumLong(m, "tensorfold:prompt_tokens_cached_total"));

        // speculative / multi-token prediction decoding
        double draft = PromParser.sum(m, "tensorfold:spec_decode_num_draft_tokens_total");
        double accepted = PromParser.sum(m, "tensorfold:spec_decode_num_accepted_tokens_total");
        st.details.put("spec_draft_tokens", (long) draft);
        st.details.put("spec_accepted_tokens", (long) accepted);
        st.details.put("spec_accept_rate", draft > 0 ? accepted / draft : null);
        double mtpDrafted = PromParser.sum(m, "tensorfold:mtp_drafted_total");
        double mtpAccepted = PromParser.sum(m, "tensorfold:mtp_accepted_total");
        st.details.put("mtp_drafted", (long) mtpDrafted);
        st.details.put("mtp_accepted", (long) mtpAccepted);
        st.details.put("mtp_accept_rate", mtpDrafted > 0 ? mtpAccepted / mtpDrafted : null);

        // latency averages from sum/count histograms
        Double ttftSum = PromParser.first(m, "tensorfold:time_to_first_token_seconds_sum");
        Double ttftCnt = PromParser.first(m, "tensorfold:time_to_first_token_seconds_count");
        if (ttftSum != null && ttftCnt != null && ttftCnt != 0) {
            st.details.put("ttft_avg_s", ttftSum / ttftCnt);
            st.details.put("ttft_count", ttftCnt.longValue());
        }
        Double tpotSum = PromParser.first(m, "tensorfold:request_time_per_output_token_seconds_sum");
        Double tpotCnt = PromParser.first(m, "tensorfold:request_time_per_output_token_seconds_count");
        if (tpotSum != null && tpotCnt != null && tpotCnt != 0) {
            st.details.put("tpot_avg_ms", 1000.0 * tpotSum / tpotCnt);
        }
        Double e2eSum = PromParser.first(m, "tensorfold:e2e_request_latency_seconds_sum");
        Double e2eCnt = PromParser.first(m, "tensorfold:e2e_request_latency_seconds_count");
        if (e2eSum != null && e2eCnt != null && e2eCnt != 0) {
            st.details.put("e2e_avg_s", e2eSum / e2eCnt);
        }

        // request counters + device memory
        st.details.put("requests_completed", sumLong(m, "tensorfold:requests_started_total"));
        st.details.put("preemptions", sumLong(m, "tensorfold:preemptions_total"));
        Double devMem = PromParser.first(m, "tensorfold:device_memory_bytes");
        if (devMem != null) {
            Map<String, Object> gpu = new LinkedHashMap<>();
            gpu.put("vram_used_bytes", devMem);
            gpu.put("vram_total_bytes", PromParser.first(m, "tensorfold:device_memory_peak_bytes"));
            st.details.put("engine_gpu", gpu);
        }

        Map<String, Object> d = st.details;
        d.put("model_name", st.model);
        d.put("backend", health.get("backend"));
        d.put("engine_version", health.get("version"));
        return st;
    }

    private static long sumLong(Map<String, List<PromParser.Sample>> m, String name) {
        return (long) Math.floor(PromParser.sum(m, name));
    }
}
