package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** llama.cpp adapter: /slots + /health + /props, per-task prefill/decode rates. */
public class LlamacppAdapter {

    /** (engine name, slot id) -> per-task timing state; survives across polls. */
    private static final Map<String, TaskState> LLAMA_TASK = new LinkedHashMap<>();
    private static final Map<String, double[]> LLAMA_LAST = new LinkedHashMap<>();

    private static final class TaskState {
        final long task;
        final double start;
        double decodeStart = Double.NaN;
        double prefillAvg;

        TaskState(long task, double start, double decodeStart, double prefillAvg) {
            this.task = task;
            this.start = start;
            this.decodeStart = decodeStart;
            this.prefillAvg = prefillAvg;
        }
    }

    private final Fetcher fetcher;

    public LlamacppAdapter(Fetcher fetcher) {
        this.fetcher = fetcher;
    }

    public EngineState collect(Map<String, Object> cfg, double now) throws Exception {
        EngineState st = EngineState.fromConfig(cfg);
        st.type = "llamacpp";
        String base = stripSlash(Json.str(cfg.get("url"), ""));
        String ename = Json.str(cfg.get("name"), base);
        try {
            st.details.put("health", fetcher.get(base + "/health", 3, true));
            st.online = true;
        } catch (Exception e) {
            st.error = "unreachable: " + e;
            return st;
        }
        try {
            Map<String, Object> props = Json.asMap(fetcher.get(base + "/props", 3, true));
            String alias = Json.str(props.get("model_alias"), "");
            String path = Json.str(props.get("model_path"), "");
            st.model = !alias.isEmpty() ? alias : path;
            st.maxCtx = Json.dbl(props.get("n_ctx"));
        } catch (Exception e) {
            // props optional
        }
        List<Map<String, Object>> slots = new ArrayList<>();
        try {
            for (Object so : Json.asList(fetcher.get(base + "/slots", 3, true))) {
                slots.add(slotRow(ename, Json.asMap(so), now));
            }
        } catch (Exception e) {
            st.details.put("slots_error", String.valueOf(e.getMessage()));
        }
        st.details.put("slots", slots);

        List<Map<String, Object>> busy = slots.stream()
                .filter(s -> Boolean.TRUE.equals(s.get("is_processing")))
                .toList();
        double prefillSum = 0;
        double decodeSum = 0;
        for (Map<String, Object> s : busy) {
            prefillSum += BasaltSupport.nvlDbl(s.get("prefill_tok_s"));
            decodeSum += BasaltSupport.nvlDbl(s.get("decode_tok_s"));
        }
        st.speed.prefillTokS = BasaltSupport.round1(prefillSum);
        st.speed.decodeTokS = BasaltSupport.round1(decodeSum);
        st.requests.running = busy.size();
        st.requests.waiting = null;
        st.requests.batchMax = slots.isEmpty() ? null : (double) slots.size();

        // last measured averages per slot, held so the display dims instead of
        // zeroing at idle (charts still plot 0).
        double lastPre = 0;
        double lastDec = 0;
        String prefix = ename + "|";
        for (Map.Entry<String, double[]> e : LLAMA_LAST.entrySet()) {
            if (e.getKey().startsWith(prefix)) {
                lastPre = Math.max(lastPre, e.getValue()[0]);
                lastDec = Math.max(lastDec, e.getValue()[1]);
            }
        }
        st.lastSpeed = new EngineState.Speed();
        st.lastSpeed.prefillTokS = BasaltSupport.round1(lastPre);
        st.lastSpeed.decodeTokS = BasaltSupport.round1(lastDec);

        boolean decodeLive = false;
        boolean prefillLive = false;
        for (Map<String, Object> s : busy) {
            String phase = Json.str(s.get("phase"), "");
            if (phase.equals("decode")) {
                decodeLive = true;
            }
            if (phase.equals("prefill")) {
                prefillLive = true;
            }
        }
        Map<String, Object> speedMeta = new LinkedHashMap<>();
        speedMeta.put("decode_live", decodeLive);
        speedMeta.put("prefill_live", prefillLive);
        st.details.put("speed_meta", speedMeta);

        // context meter: n_prompt_tokens is total KV in the slot (idle or busy);
        // fall back to processed+decoded on older servers that omit it.
        Double cap = null;
        for (Map<String, Object> s : slots) {
            Double nctx = Json.dbl(s.get("n_ctx"));
            if (nctx != null && nctx > 0 && (cap == null || nctx > cap)) {
                cap = nctx;
            }
        }
        if (cap == null) {
            cap = st.maxCtx;
        }
        st.maxCtx = cap;
        long used = 0;
        for (Map<String, Object> s : slots) {
            used = Math.max(used, slotContextTokens(s));
        }
        Map<String, Object> kvTokens = new LinkedHashMap<>();
        kvTokens.put("used", used);
        kvTokens.put("capacity", cap);
        st.details.put("kv_tokens", kvTokens);
        return st;
    }

    private Map<String, Object> slotRow(String ename, Map<String, Object> s, double now) {
        Object sid = s.get("id");
        String key = ename + "|" + sid;
        List<Object> ntList = Json.asList(s.get("next_token"));
        Map<String, Object> nt = ntList.isEmpty() ? Map.of() : Json.asMap(ntList.get(0));
        long promptDone = BasaltSupport.nvlLong(s.get("n_prompt_tokens_processed"));
        long decoded = BasaltSupport.nvlLong(nt.get("n_decoded"));
        long task = BasaltSupport.nvlLong(s.get("id_task"));
        boolean processing = Boolean.TRUE.equals(s.get("is_processing"));
        // Only count tokens the GPU actually read; cached tokens are reused.
        double effective = promptDone;

        TaskState stTask = LLAMA_TASK.get(key);
        if (stTask == null || stTask.task != task || !processing) {
            // Time from the first poll that sees this task: at most one poll
            // late, far better than inventing a start time.
            stTask = new TaskState(task, now, Double.NaN, 0.0);
            LLAMA_TASK.put(key, stTask);
        }
        double[] last = LLAMA_LAST.getOrDefault(key, new double[] { 0, 0 });
        String phase;
        double prefill;
        double decode;
        if (!processing) {
            phase = "idle";
            prefill = last[0];
            decode = last[1];
        } else if (decoded == 0) {
            phase = "prefill";
            prefill = (stTask.start > 0 && effective > 0 && now - stTask.start >= 0.5)
                    ? effective / (now - stTask.start)
                    : last[0];
            if (prefill > 0 && stTask.start > 0 && now - stTask.start >= 0.5) {
                stTask.prefillAvg = prefill;
            }
            if (prefill > 0) {
                // retain on every poll so short requests still leave a hold value
                LLAMA_LAST.put(key, new double[] { BasaltSupport.round1(prefill), last[1] });
            }
            decode = last[1];
        } else {
            if (Double.isNaN(stTask.decodeStart)) {
                stTask.decodeStart = now;
            }
            phase = "decode";
            prefill = stTask.prefillAvg > 0 ? stTask.prefillAvg : last[0];
            if (prefill <= 0 && promptDone > 0 && stTask.start > 0) {
                // prefill ended before any poll saw it (KV cache hit)
                prefill = promptDone / Math.max(now - stTask.start, 0.25);
            }
            decode = (!Double.isNaN(stTask.decodeStart) && now - stTask.decodeStart >= 0.5)
                    ? decoded / (now - stTask.decodeStart)
                    : last[1];
            if (decode > 0) {
                LLAMA_LAST.put(key, new double[] { BasaltSupport.round1(prefill), BasaltSupport.round1(decode) });
            }
        }
        Map<String, Object> slot = new LinkedHashMap<>();
        slot.put("id", sid);
        slot.put("is_processing", processing);
        slot.put("phase", phase);
        slot.put("prefill_tok_s", BasaltSupport.round1(prefill));
        slot.put("decode_tok_s", BasaltSupport.round1(decode));
        slot.put("n_prompt_tokens", s.getOrDefault("n_prompt_tokens", 0));
        slot.put("n_prompt_tokens_processed", promptDone);
        slot.put("n_prompt_tokens_cache", s.getOrDefault("n_prompt_tokens_cache", 0));
        slot.put("n_decoded", decoded);
        slot.put("n_ctx", s.getOrDefault("n_ctx", 0));
        slot.put("id_task", task);
        slot.put("speculative", s.getOrDefault("speculative", false));
        return slot;
    }

    /** KV tokens in a slot: n_prompt_tokens when exposed, else processed+decoded. */
    static long slotContextTokens(Map<String, Object> slot) {
        Double npt = Json.dbl(slot.get("n_prompt_tokens"));
        if (npt != null && npt > 0) {
            return npt.longValue();
        }
        return BasaltSupport.nvlLong(slot.get("n_prompt_tokens_processed"))
                + BasaltSupport.nvlLong(slot.get("n_decoded"));
    }

    static String stripSlash(String url) {
        int end = url.length();
        while (end > 0 && url.charAt(end - 1) == '/') {
            end--;
        }
        return url.substring(0, end);
    }
}