package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * Normalized state every adapter fills in (Python {@code new_engine_state}).
 * Public fields serialize with the exact JSON keys the dashboard reads.
 */
public class EngineState {

    public String name = "engine";
    public String type = "auto";
    public String url = "";
    public boolean online = false;
    public String model = "";

    @JsonProperty("max_ctx")
    public Double maxCtx;

    public Speed speed = new Speed();
    public Requests requests = new Requests();
    public Totals totals = new Totals();
    public List<KvTier> kv = new ArrayList<>();
    public Map<String, Object> details = new LinkedHashMap<>();
    public String error = null;

    @JsonInclude(JsonInclude.Include.NON_NULL)
    @JsonProperty("last_speed")
    public Speed lastSpeed;

    /** This engine's slice of the dashboard display map, filled each poll. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public Map<String, Object> display;

    public static EngineState fromConfig(Map<String, Object> cfg) {
        EngineState st = new EngineState();
        st.name = Json.str(cfg.get("name"), "engine");
        st.type = Json.str(cfg.get("type"), "auto");
        st.url = Json.str(cfg.get("url"), "");
        return st;
    }

    public static class Speed {
        @JsonProperty("prefill_tok_s")
        public Double prefillTokS;
        @JsonProperty("decode_tok_s")
        public Double decodeTokS;
    }

    public static class Requests {
        public int running = 0;
        public Integer waiting = 0;
        @JsonProperty("batch_max")
        public Double batchMax;
    }

    public static class Totals {
        @JsonProperty("prompt_tokens")
        public Long promptTokens;
        @JsonProperty("generated_tokens")
        public Long generatedTokens;
    }

    public static class KvTier {
        public String tier;
        @JsonProperty("used_bytes")
        public double usedBytes;
        @JsonProperty("capacity_bytes")
        public double capacityBytes;
        public double ratio;
    }
}