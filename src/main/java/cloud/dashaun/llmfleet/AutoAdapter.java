package cloud.dashaun.llmfleet;

import java.util.LinkedHashMap;
import java.util.Map;

/** auto adapter: probe basalt family, then llama slots, then seppia metrics. */
public class AutoAdapter {

    private final Fetcher fetcher;
    private final LlamacppAdapter llamacpp;
    private final SeppiaAdapter seppia;
    private final BasaltAdapter basalt;

    public AutoAdapter(Fetcher fetcher) {
        this.fetcher = fetcher;
        this.llamacpp = new LlamacppAdapter(fetcher);
        this.seppia = new SeppiaAdapter(fetcher);
        this.basalt = new BasaltAdapter(fetcher);
    }

    public EngineState collect(Map<String, Object> cfg, double now) throws Exception {
        String base = LlamacppAdapter.stripSlash(Json.str(cfg.get("url"), ""));
        String detected = BasaltSupport.detectBasaltFamily(fetcher(), base);
        if (detected == null) {
            try {
                Object j = fetcher().get(base + "/slots", 2, true);
                if (j instanceof java.util.List<?>) {
                    detected = "llamacpp";
                }
            } catch (Exception e) {
                // not llama
            }
        }
        if (detected == null) {
            try {
                String t = (String) fetcher().get(base + "/metrics", 2, false);
                if (t != null && t.contains("seppia_")) {
                    detected = "seppia";
                }
            } catch (Exception e) {
                // not seppia
            }
        }
        if (detected == null) {
            EngineState st = EngineState.fromConfig(cfg);
            st.error = "no recognized engine API at " + base;
            return st;
        }
        Map<String, Object> typed = new LinkedHashMap<>(cfg);
        typed.put("type", detected);
        EngineState st = switch (detected) {
            case "basalt" -> basalt.collect(typed, now);
            case "strata" -> basalt.collectStrata(typed, now);
            case "llamacpp" -> llamacpp.collect(typed, now);
            default -> seppia.collect(typed, now);
        };
        st.details.put("detected", detected);
        return st;
    }

    private Fetcher fetcher() {
        return fetcher;
    }
}