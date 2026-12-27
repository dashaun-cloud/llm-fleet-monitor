package cloud.dashaun.llmfleet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

/** Per-stream context rows versus aggregate-only engines in the display map. */
class DisplayStreamsTest {

    private static final class StubFetcher implements Fetcher {
        final Map<String, Object> json = new LinkedHashMap<>();
        final Map<String, String> text = new LinkedHashMap<>();

        @Override
        public Object get(String url, double timeoutSeconds, boolean asJson) throws Exception {
            return get(url, timeoutSeconds, asJson, Map.of());
        }

        @Override
        public Object get(String url, double timeoutSeconds, boolean asJson,
                Map<String, String> headers) throws Exception {
            if (asJson && json.containsKey(url)) {
                return json.get(url);
            }
            if (text.containsKey(url)) {
                return text.get(url);
            }
            throw new IllegalStateException("404 " + url);
        }
    }

    private static Map<String, Object> display(EngineState st) {
        Map<String, Object> system = new LinkedHashMap<>();
        system.put("cpu", null);
        system.put("drives", List.of());
        return Display.buildDisplay(st, List.of(), system);
    }

    @Test
    @SuppressWarnings("unchecked")
    void basaltSlotsBecomeOneRowPerStream() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8085";
        f.json.put(base + "/metrics", Map.of(
                "engine", Map.of("model", "qwen4-moe", "max_context", 16384.0),
                "live", Map.of("state", "generating", "tok_s", 50.0,
                        "slots", Map.of("active", 1.0, "queue_depth", 2.0, "total", 4.0),
                        "kv", Map.of("used_tokens", 6000.0, "capacity_tokens", 16384.0)),
                "requests", List.of()));
        f.json.put(base + "/health", Map.of());
        f.json.put(base + "/slots", List.of(
                Map.of("id", 0, "n_ctx", 16384, "ctx_used", 5000, "state", "generating",
                        "is_processing", true, "tok_s", 50.0),
                Map.of("id", 1, "n_ctx", 16384, "ctx_used", 1000, "state", "idle",
                        "is_processing", false)));
        EngineState st = new BasaltAdapter(f).collect(
                Map.of("name", "bs", "url", base), 1000.0);
        Map<String, Object> disp = display(st);
        assertEquals(true, disp.get("streams_exposed"));
        assertEquals(1, disp.get("active_streams"));
        List<Map<String, Object>> streams = (List<Map<String, Object>>) disp.get("streams");
        assertEquals(2, streams.size());
        assertEquals("0", streams.get(0).get("id"));
        assertEquals(true, streams.get(0).get("active"));
        assertEquals("generating", streams.get(0).get("status"));
        assertEquals(5000L, streams.get(0).get("used"));
        assertEquals(16384.0, streams.get(0).get("cap"));
        assertEquals("1", streams.get(1).get("id"));
        assertEquals(false, streams.get(1).get("active"));
        assertEquals("idle", streams.get(1).get("status"));
        assertEquals(1000L, streams.get(1).get("used"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void llamacppSlotsUseSlotContextTokens() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8086";
        f.json.put(base + "/health", Map.of());
        f.json.put(base + "/props", Map.of("model_alias", "llama-moe", "n_ctx", 8192.0));
        f.json.put(base + "/slots", List.of(
                Map.of("id", 0, "is_processing", true, "phase", "decode",
                        "n_prompt_tokens", 2048.0, "n_prompt_tokens_processed", 2048.0,
                        "next_token", List.of(Map.of("n_decoded", 128.0)),
                        "decode_tok_s", 30.0, "prefill_tok_s", 0.0, "n_ctx", 8192.0),
                Map.of("id", 1, "is_processing", false, "phase", "idle",
                        "n_prompt_tokens", 512.0, "n_ctx", 8192.0)));
        EngineState st = new LlamacppAdapter(f).collect(
                Map.of("name", "lc", "url", base), 1000.0);
        Map<String, Object> disp = display(st);
        assertEquals(true, disp.get("streams_exposed"));
        assertEquals(1, disp.get("active_streams"));
        List<Map<String, Object>> streams = (List<Map<String, Object>>) disp.get("streams");
        assertEquals(2, streams.size());
        assertEquals("generating", streams.get(0).get("status"));
        assertEquals(2048L, streams.get(0).get("used"));
        assertEquals(8192.0, streams.get(0).get("cap"));
        assertEquals("idle", streams.get(1).get("status"));
        assertEquals(512L, streams.get(1).get("used"));
    }

    @Test
    void vllmShowsCountAndAggregateButFlagsPerStreamGap() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:8087";
        f.text.put(base + "/metrics", """
                vllm:num_requests_running 2
                vllm:num_requests_waiting 1
                vllm:kv_cache_usage_perc 0.25
                vllm:cache_config_info{engine="0",kv_cache_size_tokens="100000"} 1
                """);
        f.json.put(base + "/v1/models",
                Map.of("data", List.of(Map.of("id", "Qwen4-35B", "max_model_len", 131072.0))));
        EngineState st = new VllmAdapter(f).collect(
                Map.of("name", "vl", "url", base), 1000.0);
        Map<String, Object> disp = display(st);
        assertEquals(false, disp.get("streams_exposed"));
        assertEquals(2, disp.get("active_streams"));
        assertTrue(((List<?>) disp.get("streams")).isEmpty());
        assertEquals(25000.0, disp.get("context_used"));
        assertEquals(131072.0, disp.get("context_cap"));
        assertNotNull(disp.get("streams_note"));
        assertTrue(String.valueOf(disp.get("streams_note")).contains("aggregate"));
    }

    @Test
    void ollamaReportsNeitherStreamsNorUsedContext() throws Exception {
        StubFetcher f = new StubFetcher();
        String base = "http://x:11435";
        f.json.put(base + "/api/tags", Map.of("models", List.of(Map.of("name", "gemma:latest"))));
        f.json.put(base + "/api/ps", Map.of("models", List.of(
                Map.of("name", "gemma:latest", "size_vram", 1000.0, "context_length", 32768.0))));
        f.json.put(base + "/api/version", Map.of("version", "0.14.5"));
        EngineState st = new OllamaAdapter(f).collect(
                Map.of("name", "ol", "url", base), 1000.0);
        Map<String, Object> disp = display(st);
        assertEquals(false, disp.get("streams_exposed"));
        assertNull(disp.get("active_streams"));
        assertNull(disp.get("context_used"));
        assertEquals(32768.0, disp.get("context_cap"));
        assertTrue(String.valueOf(disp.get("streams_note")).contains("Ollama"));
    }
}
