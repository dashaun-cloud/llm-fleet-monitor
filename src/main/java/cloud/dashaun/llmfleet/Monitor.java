package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Fleet polling: every configured engine gets its own poller thread so an
 * unreachable or slow engine never delays the live cards of the others. There
 * is no history or log store here; metric history belongs to the LGTM stack.
 */
public class Monitor {

    private record EngineCfg(String name, Map<String, Object> cfg, Object adapter) {
    }

    private final Fetcher fetcher = new HttpUtil();
    private Map<String, Object> cfg;
    private double pollS;
    private double uiMs;
    private final List<EngineCfg> engineCfgs = new ArrayList<>();
    private final Map<String, EngineState> latest = new LinkedHashMap<>();
    private final Object lock = new Object();
    private volatile boolean stop;
    private volatile double lastSampleAt;

    public Monitor(Map<String, Object> cfg) {
        applyConfig(cfg);
        synchronized (lock) {
            for (EngineCfg ec : engineCfgs) {
                latest.put(ec.name, placeholder(ec.cfg));
            }
        }
    }

    private void applyConfig(Map<String, Object> cfg) {
        this.cfg = cfg;
        this.pollS = ConfigNorm.pollIntervalS(cfg);
        this.uiMs = ConfigNorm.uiRefreshMs(cfg, pollS);
        engineCfgs.clear();
        for (Map<String, Object> ecfg : ConfigNorm.engineList(cfg)) {
            String name = Json.str(ecfg.get("name"), "engine");
            String type = Json.str(ecfg.get("type"), "auto");
            engineCfgs.add(new EngineCfg(name, ecfg, adapterFor(type)));
        }
    }

    private Object adapterFor(String type) {
        return switch (type) {
            case "llamacpp" -> new LlamacppAdapter(fetcher);
            case "seppia" -> new SeppiaAdapter(fetcher);
            case "basalt", "strata" -> new BasaltAdapter(fetcher);
            case "ollama" -> new OllamaAdapter(fetcher);
            case "vllm" -> new VllmAdapter(fetcher);
            case "tensorfold" -> new TensorfoldAdapter(fetcher);
            default -> new AutoAdapter(fetcher);
        };
    }

    private static Map<String, Object> emptySystem() {
        Map<String, Object> system = new LinkedHashMap<>();
        system.put("cpu", null);
        system.put("drives", List.of());
        return system;
    }

    private static EngineState placeholder(Map<String, Object> ecfg) {
        EngineState st = EngineState.fromConfig(ecfg);
        if (Boolean.FALSE.equals(ecfg.get("enabled"))) {
            st.details.put("disabled", true);
        }
        st.display = Display.buildDisplay(st, List.of(), emptySystem());
        return st;
    }

    private EngineState sample(EngineCfg ec, double now) {
        EngineState st;
        try {
            st = collect(ec.adapter, ec.cfg, now);
        } catch (Exception e) {
            // an adapter must never kill the monitor
            st = EngineState.fromConfig(ec.cfg);
            st.error = "adapter crashed: " + e;
        }
        st.display = Display.buildDisplay(st, List.of(), emptySystem());
        return st;
    }

    /** One synchronous sweep of every engine (used by --once and tests). */
    public void refresh() {
        double now = System.currentTimeMillis() / 1000.0;
        for (EngineCfg ec : engineCfgs) {
            if (Boolean.FALSE.equals(ec.cfg.get("enabled"))) {
                continue;
            }
            EngineState st = sample(ec, now);
            synchronized (lock) {
                latest.put(ec.name, st);
            }
        }
        lastSampleAt = now;
    }

    private void pollLoop(EngineCfg ec) {
        while (!stop) {
            long t0 = System.nanoTime();
            EngineState st = sample(ec, System.currentTimeMillis() / 1000.0);
            synchronized (lock) {
                latest.put(ec.name, st);
            }
            lastSampleAt = System.currentTimeMillis() / 1000.0;
            double elapsed = (System.nanoTime() - t0) / 1e9;
            double wait = Math.max(0.05, pollS - elapsed);
            try {
                Thread.sleep((long) (wait * 1000));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    /** Spawns one virtual polling thread per enabled engine and waits for stop. */
    public void run() {
        List<Thread> threads = new ArrayList<>();
        for (EngineCfg ec : engineCfgs) {
            if (Boolean.FALSE.equals(ec.cfg.get("enabled"))) {
                continue;
            }
            Thread t = Thread.ofVirtual().name("llm-poll-" + ec.name)
                    .start(() -> pollLoop(ec));
            threads.add(t);
        }
        for (Thread t : threads) {
            try {
                t.join();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    public void stop() {
        stop = true;
    }

    public Map<String, Object> get() {
        List<EngineState> engines = new ArrayList<>();
        synchronized (lock) {
            for (EngineCfg ec : engineCfgs) {
                EngineState st = latest.get(ec.name);
                engines.add(st != null ? st : placeholder(ec.cfg));
            }
        }
        EngineState lead = null;
        for (EngineState st : engines) {
            if (st.online) {
                lead = st;
                break;
            }
        }
        if (lead == null && !engines.isEmpty()) {
            lead = engines.get(0);
        }
        Map<String, Object> system = emptySystem();
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("ts", lastSampleAt > 0 ? lastSampleAt : System.currentTimeMillis() / 1000.0);
        state.put("version", LlmFleetMonitorApplication.VERSION);
        state.put("engines", engines);
        state.put("display_engine", lead == null ? "" : lead.name);
        state.put("gpus", List.of());
        state.put("system", system);
        state.put("display", Display.buildDisplay(lead, List.of(), system));
        state.put("poll_interval_s", pollS);
        state.put("ui_refresh_ms", uiMs);
        state.put("ui", ConfigNorm.normalizeUi(cfg));
        return state;
    }

    private static EngineState collect(Object adapter, Map<String, Object> ecfg, double now)
            throws Exception {
        if (adapter instanceof AutoAdapter a) {
            return a.collect(ecfg, now);
        }
        if (adapter instanceof LlamacppAdapter a) {
            return a.collect(ecfg, now);
        }
        if (adapter instanceof SeppiaAdapter a) {
            return a.collect(ecfg, now);
        }
        if (adapter instanceof BasaltAdapter a) {
            return "strata".equals(Json.str(ecfg.get("type"), ""))
                    ? a.collectStrata(ecfg, now) : a.collect(ecfg, now);
        }
        if (adapter instanceof OllamaAdapter a) {
            return a.collect(ecfg, now);
        }
        if (adapter instanceof VllmAdapter a) {
            return a.collect(ecfg, now);
        }
        if (adapter instanceof TensorfoldAdapter a) {
            return a.collect(ecfg, now);
        }
        throw new IllegalStateException("unknown adapter");
    }
}
