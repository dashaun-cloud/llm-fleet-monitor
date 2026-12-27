package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Ollama adapter: /api/version + /api/tags (installed models) + /api/ps
 * (currently loaded models with VRAM and context). Ollama exposes no
 * Prometheus /metrics, so speed and KV come from the loaded-model list.
 */
public class OllamaAdapter {

    private final Fetcher fetcher;

    public OllamaAdapter(Fetcher fetcher) {
        this.fetcher = fetcher;
    }

    public EngineState collect(Map<String, Object> cfg, double now) throws Exception {
        EngineState st = EngineState.fromConfig(cfg);
        st.type = "ollama";
        String base = LlamacppAdapter.stripSlash(Json.str(cfg.get("url"), ""));

        List<Object> tags;
        try {
            Map<String, Object> t = Json.asMap(fetcher.get(base + "/api/tags", 3, true));
            tags = Json.asList(t.get("models"));
        } catch (Exception e) {
            st.error = "unreachable: " + e;
            return st;
        }
        st.online = true;

        String version = "";
        try {
            Map<String, Object> v = Json.asMap(fetcher.get(base + "/api/version", 2, true));
            version = Json.str(v.get("version"), "");
        } catch (Exception e) {
            // version optional
        }

        List<Object> loaded = List.of();
        try {
            Map<String, Object> ps = Json.asMap(fetcher.get(base + "/api/ps", 3, true));
            loaded = Json.asList(ps.get("models"));
        } catch (Exception e) {
            // nothing loaded yet is normal
        }

        // The loaded model drives the header; fall back to the first installed tag.
        if (!loaded.isEmpty()) {
            Map<String, Object> first = Json.asMap(loaded.get(0));
            st.model = Json.str(first.get("name"), "");
            st.maxCtx = Json.dbl(first.get("context_length"));
        } else if (!tags.isEmpty()) {
            st.model = Json.str(Json.asMap(tags.get(0)).get("name"), "");
        }

        // VRAM footprint of everything currently resident.
        double vram = 0;
        List<Object> loadedRows = new ArrayList<>();
        for (Object o : loaded) {
            Map<String, Object> m = Json.asMap(o);
            vram += BasaltSupport.nvlDbl(m.get("size_vram"));
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("name", m.get("name"));
            row.put("size_vram", m.get("size_vram"));
            row.put("context_length", m.get("context_length"));
            row.put("expires_at", m.get("expires_at"));
            row.put("runner", m.get("runner"));
            loadedRows.add(row);
        }
        if (vram > 0) {
            Map<String, Object> gpu = new LinkedHashMap<>();
            gpu.put("vram_used_bytes", vram);
            st.details.put("engine_gpu", gpu);
        }

        List<Object> modelRows = new ArrayList<>();
        for (Object o : tags) {
            Map<String, Object> m = Json.asMap(o);
            Map<String, Object> det = Json.asMap(m.get("details"));
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("name", m.get("name"));
            row.put("size", m.get("size"));
            row.put("quantization_level", det.get("quantization_level"));
            row.put("parameter_size", det.get("parameter_size"));
            row.put("family", det.get("family"));
            row.put("capabilities", m.get("capabilities"));
            modelRows.add(row);
        }

        st.details.put("version", version);
        st.details.put("models", modelRows);
        st.details.put("loaded", loadedRows);
        st.details.put("status", loaded.isEmpty() ? "idle" : "loaded");
        return st;
    }
}
