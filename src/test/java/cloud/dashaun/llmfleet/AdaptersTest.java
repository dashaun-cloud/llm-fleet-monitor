package cloud.dashaun.llmfleet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

/** Each engine adapter against a canned fetcher, no network. */
class AdaptersTest {

    private static final class StubFetcher implements Fetcher {
        final Map<String, Object> json = new LinkedHashMap<>();
        final Map<String, String> text = new LinkedHashMap<>();
        final Map<String, String> lastHeaders = new LinkedHashMap<>();

        @Override
        public Object get(String url, double timeoutSeconds, boolean asJson) throws Exception {
            return get(url, timeoutSeconds, asJson, Map.of());
        }

        @Override
        public Object get(String url, double timeoutSeconds, boolean asJson,
                Map<String, String> headers) throws Exception {
            lastHeaders.clear();
            if (headers != null) {
                lastHeaders.putAll(headers);
            }
            if (asJson && json.containsKey(url)) {
                return json.get(url);
            }
            if (text.containsKey(url)) {
                return text.get(url);
            }
            throw new IllegalStateException("404 " + url);
        }
    }

    @Test
    void llamacppReadsSlotsPropsAndHealth() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8082";
        f.json.put(base + "/health", Map.of());
        f.json.put(base + "/props", Map.of("model_alias", "qwen-3", "n_ctx", 4096.0));
        f.json.put(base + "/slots", List.of(Map.of(
                "id", 0, "is_processing", true, "phase", "decode",
                "decode_tok_s", 42.0, "prefill_tok_s", 0.0, "n_ctx", 4096.0)));
        LlamacppAdapter adapter = new LlamacppAdapter(f);
        String base2 = base;
        // poll 1: task seen, prefill phase
        f.json.put(base2 + "/slots", List.of(Map.of(
                "id", 0, "is_processing", true, "id_task", 7,
                "n_prompt_tokens_processed", 100.0)));
        adapter.collect(Map.of("name", "lc", "url", base2), 1000.0);
        // poll 2: decoding starts, decodeStart latched
        f.json.put(base2 + "/slots", List.of(Map.of(
                "id", 0, "is_processing", true, "id_task", 7,
                "n_prompt_tokens_processed", 100.0,
                "next_token", List.of(Map.of("n_decoded", 5.0)))));
        adapter.collect(Map.of("name", "lc", "url", base2), 1010.0);
        // poll 3: 420 tokens over 10s of decode = 42 tok/s
        f.json.put(base2 + "/slots", List.of(Map.of(
                "id", 0, "is_processing", true, "id_task", 7,
                "n_prompt_tokens_processed", 100.0,
                "next_token", List.of(Map.of("n_decoded", 420.0)))));
        EngineState st = adapter.collect(Map.of("name", "lc", "url", base2), 1020.0);
        assertTrue(st.online);
        assertEquals("qwen-3", st.model);
        assertEquals(4096.0, st.maxCtx);
        assertEquals(1, st.requests.running);
        assertEquals(42.0, st.speed.decodeTokS);
    }

    @Test
    void seppiaReadsPromMetrics() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8081";
        f.text.put(base + "/metrics", """
                seppia_live_decode_tok_s 10
                seppia_live_prefill_tok_s 100
                seppia_requests_running 2
                seppia_requests_waiting 1
                seppia_batch_size_max 8
                seppia_tokens_prompt_total 5
                seppia_tokens_generated_total 6
                """);
        f.json.put(base + "/health", Map.of("ready", true));
        f.json.put(base + "/v1/models",
                Map.of("data", List.of(Map.of("id", "sep-model", "max_model_len", 8192.0))));
        EngineState st = new SeppiaAdapter(f)
                .collect(Map.of("name", "sp", "url", base), 1000.0);
        assertTrue(st.online);
        assertEquals(10.0, st.speed.decodeTokS);
        assertEquals(100.0, st.speed.prefillTokS);
        assertEquals(2, st.requests.running);
        assertEquals(1, st.requests.waiting);
        assertEquals(8.0, st.requests.batchMax);
        assertEquals("sep-model", st.model);
        assertEquals(8192.0, st.maxCtx);
        assertEquals(5L, st.totals.promptTokens);
        assertEquals(6L, st.totals.generatedTokens);
    }

    @Test
    void basaltReadsEngineAndLive() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8083";
        f.json.put(base + "/metrics", Map.of(
                "engine", Map.of("model", "basalt-m", "max_context", 16384.0),
                "live", Map.of("state", "generating", "tok_s", 55.0),
                "requests", List.of()));
        f.json.put(base + "/health", Map.of());
        f.json.put(base + "/slots", List.of());
        EngineState st = new BasaltAdapter(f)
                .collect(Map.of("name", "bs", "url", base), 1000.0);
        assertTrue(st.online);
        assertEquals("basalt-m", st.model);
        assertEquals(16384.0, st.maxCtx);
        assertEquals(55.0, st.speed.decodeTokS);
        assertTrue(BasaltSupport.engineIsBasalt(st));
    }

    @Test
    void basaltIdleSlotsKeepContextMeter() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8084";
        // live.kv reads 0 while idle; the slot keeps the resident context
        f.json.put(base + "/metrics", Map.of(
                "engine", Map.of("model", "basalt-m", "max_context", 131072.0),
                "live", Map.of("state", "idle",
                        "kv", Map.of("used_tokens", 0.0, "capacity_tokens", 131072.0)),
                "requests", List.of()));
        f.json.put(base + "/health", Map.of());
        f.json.put(base + "/slots", List.of(
                Map.of("id", 0, "n_ctx", 131072, "ctx_used", 60043, "state", "idle")));
        EngineState st = new BasaltAdapter(f)
                .collect(Map.of("name", "bs", "url", base), 1000.0);
        Map<String, Object> kt = (Map<String, Object>) st.details.get("kv_tokens");
        assertEquals(60043.0, kt.get("used"));
        assertEquals(131072.0, kt.get("capacity"));
    }

    @Test
    void basaltSendsBearerKeyWhenConfigured() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8088";
        f.json.put(base + "/metrics", Map.of(
                "engine", Map.of("model", "qwen4-35b-a3b-nvfp4-basalt", "max_context", 131072.0),
                "live", Map.of("state", "idle"),
                "requests", List.of()));
        f.json.put(base + "/health", Map.of("service", "basalt"));
        f.json.put(base + "/slots", List.of(
                Map.of("id", 0, "n_ctx", 131072, "ctx_used", 66033, "state", "idle")));
        EngineState st = new BasaltAdapter(f).collect(
                Map.of("name", "zb", "url", base, "api_key", "sk-zeph"), 1000.0);
        assertTrue(st.online);
        assertEquals("qwen4-35b-a3b-nvfp4-basalt", st.model);
        assertEquals("Bearer sk-zeph", f.lastHeaders.get("Authorization"));
    }

    @Test
    void unreachableEngineReportsError() throws Exception {
        StubFetcher f = new StubFetcher();
        EngineState st = new LlamacppAdapter(f)
                .collect(Map.of("name", "lc", "url", "http://x:9"), 1000.0);
        assertFalse(st.online);
        assertTrue(st.error.startsWith("unreachable"));
    }

    @Test
    void ollamaReadsTagsAndLoadedModels() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:11434";
        f.json.put(base + "/api/tags", Map.of("models", List.of(
                Map.of("name", "clef:latest", "size", 18000000000.0,
                        "details", Map.of("quantization_level", ""),
                        "capabilities", List.of("decision", "vision")))));
        f.json.put(base + "/api/ps", Map.of("models", List.of(
                Map.of("name", "clef:latest", "size_vram", 18090547716.0,
                        "context_length", 16384.0, "runner", "mlx"))));
        f.json.put(base + "/api/version", Map.of("version", "0.14.5"));
        EngineState st = new OllamaAdapter(f)
                .collect(Map.of("name", "ol", "url", base), 1000.0);
        assertTrue(st.online);
        assertEquals("clef:latest", st.model);
        assertEquals(16384.0, st.maxCtx);
        assertEquals("0.14.5", st.details.get("version"));
        assertEquals("loaded", st.details.get("status"));
    }

    @Test
    void vllmReadsPromMetricsAndSendsApiKey() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8000";
        f.text.put(base + "/metrics", """
                vllm:num_requests_running 2
                vllm:num_requests_waiting 1
                vllm:prompt_tokens_total 100
                vllm:generation_tokens_total 50
                vllm:kv_cache_usage_perc 0.25
                vllm:cache_config_info{engine="0",kv_cache_size_tokens="843835"} 1
                vllm:prefix_cache_hits_total 10
                vllm:prefix_cache_queries_total 20
                vllm:time_to_first_token_seconds_sum 2
                vllm:time_to_first_token_seconds_count 4
                vllm:time_per_output_token_seconds_sum 0.5
                vllm:time_per_output_token_seconds_count 10
                """);
        f.json.put(base + "/v1/models",
                Map.of("data", List.of(Map.of("id", "Qwen4-35B", "max_model_len", 131072.0))));
        EngineState st = new VllmAdapter(f).collect(
                Map.of("name", "vl", "url", base, "api_key", "sk-test"), 1000.0);
        assertTrue(st.online);
        assertEquals("Qwen4-35B", st.model);
        assertEquals(131072.0, st.maxCtx);
        assertEquals(2, st.requests.running);
        assertEquals(1, st.requests.waiting);
        assertEquals(100L, st.totals.promptTokens);
        assertEquals(50L, st.totals.generatedTokens);
        assertEquals(0.25, st.kv.get(0).ratio);
        Map<String, Object> kt = (Map<String, Object>) st.details.get("kv_tokens");
        assertEquals(210958.8, kt.get("used"));
        assertEquals(131072.0, kt.get("capacity"));
        assertEquals(0.5, st.details.get("prefix_hit_rate"));
        assertEquals(0.5, st.details.get("ttft_avg_s"));
        assertEquals("Bearer sk-test", f.lastHeaders.get("Authorization"));
    }

    @Test
    void tensorfoldReadsHealthAndMetrics() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8888";
        f.text.put(base + "/metrics", """
                tensorfold:requests_running 1
                tensorfold:requests_waiting 0
                tensorfold:prompt_tokens_total 180474735
                tensorfold:generation_tokens_total 832104
                tensorfold:kv_cache_usage_perc 0.1
                tensorfold:prefix_cache_hits_total 177480480
                tensorfold:prefix_cache_queries_total 180474735
                tensorfold:request_prefill_seconds_sum 2184
                tensorfold:request_prompt_tokens_sum 180474735
                tensorfold:request_decode_seconds_sum 12751
                tensorfold:lanes 4
                """);
        f.json.put(base + "/health", Map.of(
                "status", "ok", "model", "DeepSeek-V4.1-Flash-1214",
                "live", Map.of("decode_tokens_per_second", 42.0,
                        "prefill_tokens_per_second", 900.0),
                "backend", "cuda", "version", "1.4.2"));
        f.json.put(base + "/v1/models",
                Map.of("data", List.of(Map.of("id", "DeepSeek-V4.1-Flash-1214",
                        "max_model_len", 1048576.0))));
        EngineState st = new TensorfoldAdapter(f)
                .collect(Map.of("name", "tf", "url", base), 1000.0);
        assertTrue(st.online);
        assertEquals("DeepSeek-V4.1-Flash-1214", st.model);
        assertEquals(1, st.requests.running);
        assertEquals(180474735L, st.totals.promptTokens);
        assertEquals(832104L, st.totals.generatedTokens);
        assertEquals(900.0, st.speed.prefillTokS);
        assertEquals(42.0, st.speed.decodeTokS);
        assertEquals(0.1, st.kv.get(0).ratio);
        Map<String, Object> kt = (Map<String, Object>) st.details.get("kv_tokens");
        assertEquals(104857.6, kt.get("used"));
        assertEquals(1048576.0, kt.get("capacity"));
        assertEquals(4.0, st.details.get("lanes"));
        Map<String, Object> sm = (Map<String, Object>) st.details.get("speed_meta");
        assertEquals(true, sm.get("decode_live"));
        assertEquals(true, sm.get("prefill_live"));
    }

    @Test
    void tensorfoldFallsBackToHealthConnectionsWhenGaugesReadZero() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8888";
        // TensorFold 1.4.2 leaves both gauges at 0 mid-decode; health live
        // carries the real stream counts.
        f.text.put(base + "/metrics", """
                tensorfold:requests_running 0
                tensorfold:requests_waiting 0
                tensorfold:generation_tokens_running 626
                """);
        f.json.put(base + "/health", Map.of(
                "status", "ok", "model", "DeepSeek-V4.1-Flash-1214",
                "live", Map.of("connections", 15.0, "waiting", 11.0,
                        "decode_tokens_per_second", 80.5,
                        "prefill_tokens_per_second", 0.0)));
        EngineState st = new TensorfoldAdapter(f)
                .collect(Map.of("name", "tf", "url", base), 1000.0);
        assertEquals(15, st.requests.running);
        assertEquals(11, st.requests.waiting);
        Map<String, Object> sm = (Map<String, Object>) st.details.get("speed_meta");
        assertEquals(true, sm.get("decode_live"));
    }

    @Test
    void tensorfoldIdleLiveZeroShowsZeroNotCumulative() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8888";
        // cumulative sums would give ~65 tok/s if the idle live 0.0 were dropped
        f.text.put(base + "/metrics", """
                tensorfold:generation_tokens_total 843891
                tensorfold:request_decode_seconds_sum 12924.85
                """);
        f.json.put(base + "/health", Map.of(
                "status", "ok", "model", "DeepSeek-V4.1-Flash-1214",
                "live", Map.of("decode_tokens_per_second", 0.0,
                        "prefill_tokens_per_second", 0.0)));
        EngineState st = new TensorfoldAdapter(f)
                .collect(Map.of("name", "tf", "url", base), 1000.0);
        assertEquals(0.0, st.speed.decodeTokS);
        assertEquals(0.0, st.speed.prefillTokS);
        Map<String, Object> sm = (Map<String, Object>) st.details.get("speed_meta");
        assertEquals(false, sm.get("decode_live"));
        assertEquals(false, sm.get("prefill_live"));
    }

    @Test
    void tensorfoldHoldsResidentContextAcrossGaugeFlicker() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8889";
        f.json.put(base + "/v1/models",
                Map.of("data", List.of(Map.of("id", "GLM-5.3-Flash",
                        "max_model_len", 1048576.0))));
        TensorfoldAdapter ad = new TensorfoldAdapter(f);
        f.text.put(base + "/metrics", "tensorfold:kv_cache_usage_perc 0.377\n");
        EngineState a = ad.collect(Map.of("name", "tf", "url", base), 1000.0);
        assertEquals(395313.2, ((Map<String, Object>) a.details.get("kv_tokens")).get("used"));
        // the gauge flickers to 0 between decode bursts; the resident cache holds
        f.text.put(base + "/metrics", "tensorfold:kv_cache_usage_perc 0\n");
        EngineState b = ad.collect(Map.of("name", "tf", "url", base), 1003.0);
        assertEquals(395313.2, ((Map<String, Object>) b.details.get("kv_tokens")).get("used"));
        // a partial low reading inside the window does not lower the held value
        f.text.put(base + "/metrics", "tensorfold:kv_cache_usage_perc 0.1\n");
        EngineState b2 = ad.collect(Map.of("name", "tf", "url", base), 1006.0);
        assertEquals(395313.2, ((Map<String, Object>) b2.details.get("kv_tokens")).get("used"));
        // once the low reading persists past the resync window it wins
        EngineState c = ad.collect(Map.of("name", "tf", "url", base), 1030.0);
        assertEquals(104857.6, ((Map<String, Object>) c.details.get("kv_tokens")).get("used"));
        // after a quiet stretch the held value expires and reads zero
        f.text.put(base + "/metrics", "tensorfold:kv_cache_usage_perc 0\n");
        EngineState d = ad.collect(Map.of("name", "tf", "url", base), 1120.0);
        assertEquals(0.0, ((Map<String, Object>) d.details.get("kv_tokens")).get("used"));
    }
}