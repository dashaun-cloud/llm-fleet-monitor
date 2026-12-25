package ai.dashaun.llmmonitor;

import java.io.IOException;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The polling loop: every interval it refreshes every engine and the host,
 * writes one history row, and assembles the state blob the dashboard polls
 * (Python {@code Monitor}).
 */
public class Monitor {

    private static final String[] MERGE_KEYS = { "engines", "poll_interval_s",
            "background_poll_interval_s", "ui_refresh_ms", "retention_hours", "disks", "ui" };

    private String configPath;
    private Map<String, Object> cfg;
    private double pollS;
    private double bgS;
    private double uiMs;
    private double retentionS;
    private final HistoryStore hist;
    private HostStats host;
    private Map<String, Object> state;
    private final Object lock = new Object();
    private volatile boolean stop;
    private final Map<String, List<Map<String, Object>>> recentRing = new LinkedHashMap<>();
    private final Map<String, Object> adapters;
    // adaptive polling: the display engine samples every poll tick, every other
    // engine only once background_poll_interval_s elapses; lastState caches the
    // last sample so the dashboard keeps showing background engines between polls.
    private final Map<String, Double> nextDue = new LinkedHashMap<>();
    private final Map<String, EngineState> lastState = new LinkedHashMap<>();

    public Monitor(Map<String, Object> cfg, String configPath, HistoryStore hist) {
        this.hist = hist;
        Fetcher fetcher = new HttpUtil();
        this.adapters = new LinkedHashMap<>();
        this.adapters.put("auto", new AutoAdapter(fetcher));
        this.adapters.put("llamacpp", new LlamacppAdapter(fetcher));
        this.adapters.put("seppia", new SeppiaAdapter(fetcher));
        this.adapters.put("basalt", new BasaltAdapter(fetcher));
        this.adapters.put("strata", new BasaltAdapter(fetcher));
        this.adapters.put("ollama", new OllamaAdapter(fetcher));
        this.adapters.put("vllm", new VllmAdapter(fetcher));
        this.adapters.put("tensorfold", new TensorfoldAdapter(fetcher));
        this.configPath = configPath;
        applyConfig(cfg);
        Map<String, Object> emptySystem = new LinkedHashMap<>();
        emptySystem.put("cpu", null);
        emptySystem.put("drives", List.of());
        this.state = Map.of("ts", 0.0, "version", LlmMonitorApplication.VERSION,
                "engines", List.of(), "gpus", List.of(),
                "system", emptySystem,
                "display", Display.buildDisplay(null, List.of(), emptySystem));
    }

    public boolean configWritable() {
        return configPath != null && !Boolean.FALSE.equals(cfg.get("allow_config_write"));
    }

    /** Full config plus live-derived values and the machine's disk list. */
    public Map<String, Object> publicConfig() {
        Map<String, Object> c;
        synchronized (lock) {
            c = Json.asMap(Json.parse(Json.write(cfg)));
        }
        c.put("poll_interval_s", pollS);
        c.put("background_poll_interval_s", bgS);
        c.put("ui_refresh_ms", uiMs);
        c.put("retention_hours", retentionS / 3600.0);
        c.put("ui", ConfigNorm.normalizeUi(c));
        c.put("available_disks", HostStats.detectDisks());
        return c;
    }

    private void applyConfig(Map<String, Object> cfg) {
        this.cfg = cfg;
        this.pollS = ConfigNorm.pollIntervalS(cfg);
        this.bgS = ConfigNorm.backgroundPollS(cfg);
        this.uiMs = ConfigNorm.uiRefreshMs(cfg, pollS);
        this.retentionS = ConfigNorm.retentionSeconds(cfg);
        nextDue.clear();
        lastState.clear();
        hist.retentionS = retentionS;
        this.host = new HostStats(ConfigNorm.disksList(cfg));
        try {
            hist.ensureDriveColumns(ConfigNorm.disksList(cfg));
        } catch (SQLException e) {
            // columns get added on the next add()
        }
    }

    /** Validate, merge, persist, and apply a settings POST (Python save_config). */
    public Map<String, Object> saveConfig(Map<String, Object> cfgIn) throws IOException {
        Map<String, Object> normalized = ConfigNorm.normalizeMonitorConfig(cfgIn);
        synchronized (lock) {
            Map<String, Object> merged = new LinkedHashMap<>(cfg);
            for (String key : MERGE_KEYS) {
                if (normalized.containsKey(key)) {
                    merged.put(key, normalized.get(key));
                }
            }
            if (normalized.containsKey("display_engine")) {
                Object de = normalized.get("display_engine");
                if (ConfigNorm.truthy(de)) {
                    merged.put("display_engine", de);
                } else {
                    merged.remove("display_engine");
                }
            }
            if (configPath != null) {
                ConfigNorm.saveMonitorConfig(configPath, merged);
            }
            applyConfig(merged);
            return merged;
        }
    }

    public void refresh() {
        double now = System.currentTimeMillis() / 1000.0;
        List<Map<String, Object>> cfgEngines;
        synchronized (lock) {
            cfgEngines = ConfigNorm.engineList(cfg);
        }
        String displayPref = displayEngineName();
        List<EngineState> engines = new ArrayList<>();
        List<EngineState> sampled = new ArrayList<>();
        for (Map<String, Object> ecfg : cfgEngines) {
            String name = Json.str(ecfg.get("name"), "");
            if (Boolean.FALSE.equals(ecfg.get("enabled"))) {
                EngineState st = EngineState.fromConfig(ecfg);
                st.details.put("disabled", true);
                engines.add(st);
                continue;
            }
            boolean isDisplay = !displayPref.isEmpty() && displayPref.equals(name);
            Double due = nextDue.get(name);
            EngineState st;
            if (isDisplay || due == null || now >= due) {
                Object adapter = adapters.getOrDefault(Json.str(ecfg.get("type"), "auto"),
                        adapters.get("auto"));
                try {
                    st = collect(adapter, ecfg, now);
                } catch (Exception e) {
                    // an adapter must never kill the monitor
                    st = EngineState.fromConfig(ecfg);
                    st.error = "adapter crashed: " + e;
                }
                nextDue.put(name, now + (isDisplay ? pollS : bgS));
                lastState.put(name, st);
                sampled.add(st);
            } else {
                // background engine not due yet: reuse its last sample
                st = lastState.get(name);
                if (st == null) {
                    // never sampled (should not happen); force a sample now
                    nextDue.remove(name);
                    continue;
                }
            }
            engines.add(st);
        }
        // engine keeps only ~12 requests; accumulate a 50-deep ring across polls
        for (EngineState st : engines) {
            List<Object> cur = Json.asList(st.details.get("recent_requests"));
            if (cur.isEmpty()) {
                continue;
            }
            List<Map<String, Object>> ring = recentRing.computeIfAbsent(st.name,
                    k -> new ArrayList<>());
            Set<Object> ids = new HashSet<>();
            for (Map<String, Object> r : ring) {
                ids.add(r.get("id"));
            }
            for (Object o : cur) {
                Map<String, Object> r = Json.asMap(o);
                if (!ids.contains(r.get("id"))) {
                    ring.add(0, r);
                    ids.add(r.get("id"));
                }
            }
            while (ring.size() > 50) {
                ring.remove(ring.size() - 1);
            }
            st.details.put("recent_requests", ring);
        }
        List<Map<String, Object>> gpuRows = GpuStats.gpus();
        Map<String, Object> system = host.sample();
        // the first online engine drives the headline speed and the history row
        EngineState lead = pickLeadEngine(engines);
        // every engine carries its own display map so the dashboard can switch
        // the whole view to it from the engine tabs
        for (EngineState st : engines) {
            st.display = Display.buildDisplay(st, gpuRows, system);
        }
        try {
            // the lead row keeps the empty engine tag so the default chart view
            // and pre-per-engine legacy rows stay compatible; every other engine
            // sampled this tick gets its own row
            for (EngineState st : sampled) {
                if (st == lead) {
                    continue;
                }
                hist.add(now, st.name, st, null, null);
            }
            hist.add(now, "", lead, gpuRows, system);
            Map<String, Object> display = Display.buildDisplay(lead, gpuRows, system);
            hist.logTick(now, display);
        } catch (SQLException e) {
            // history write failed; keep polling
        }
        Map<String, Object> newState = new LinkedHashMap<>();
        newState.put("ts", now);
        newState.put("version", LlmMonitorApplication.VERSION);
        newState.put("engines", engines);
        newState.put("display_engine", lead == null ? "" : lead.name);
        newState.put("gpus", gpuRows);
        newState.put("system", system);
        newState.put("display", Display.buildDisplay(lead, gpuRows, system));
        newState.put("capabilities", GpuStats.monitorCapabilities());
        newState.put("poll_interval_s", pollS);
        newState.put("ui_refresh_ms", uiMs);
        newState.put("ui", ConfigNorm.normalizeUi(cfg));
        Map<String, Object> activeLog;
        try {
            activeLog = hist.activeLog();
        } catch (SQLException e) {
            activeLog = null;
        }
        newState.put("log", activeLog);
        synchronized (lock) {
            state = newState;
        }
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

    private String displayEngineName() {
        synchronized (lock) {
            Object de = cfg.get("display_engine");
            return ConfigNorm.truthy(de) ? String.valueOf(de) : "";
        }
    }

    private EngineState pickLeadEngine(List<EngineState> engines) {
        String pref = displayEngineName();
        if (!pref.isEmpty()) {
            for (EngineState e : engines) {
                if (pref.equals(e.name)) {
                    return e;
                }
            }
        }
        for (EngineState e : engines) {
            if (e.online) {
                return e;
            }
        }
        return engines.isEmpty() ? null : engines.get(0);
    }

    public void run() {
        while (!stop) {
            long t0 = System.nanoTime();
            try {
                refresh();
            } catch (Exception e) {
                // one bad poll must not kill the loop
            }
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

    public void stop() {
        stop = true;
    }

    public Map<String, Object> get() {
        synchronized (lock) {
            return state;
        }
    }

    public List<Map<String, Object>> series(double window, String engine) throws SQLException {
        List<Object> drives;
        String tag = engine == null ? "" : engine.strip();
        synchronized (lock) {
            drives = new ArrayList<>(ConfigNorm.disksList(cfg));
            if (!tag.isEmpty()) {
                EngineState lead = pickLeadEngine(new ArrayList<>(lastState.values()));
                // lead rows carry the empty tag, so its name maps back to it
                if (lead != null && tag.equals(lead.name)) {
                    tag = "";
                }
            }
        }
        return hist.series(window, pollS, drives, tag);
    }

    public double retentionSeconds() {
        return retentionS;
    }

    public HistoryStore history() {
        return hist;
    }
}