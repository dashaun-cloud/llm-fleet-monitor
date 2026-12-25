package ai.dashaun.llmmonitor;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * One row per poll in SQLite, so history survives restarts and runs for days
 * without growing memory. Rows older than the retention are purged. Saved log
 * sessions live in the same database but are never purged.
 */
public class HistoryStore {

    private static final Pattern UNSAFE = Pattern.compile("[^A-Za-z0-9_]");

    private static final String SCHEMA_SQL = """
            CREATE TABLE IF NOT EXISTS samples (
              ts REAL NOT NULL,
              engine TEXT NOT NULL DEFAULT '',
              decode REAL, prefill REAL,
              gpu0_util REAL, gpu0_mem REAL, gpu0_temp REAL, gpu0_power REAL,
              gpu1_util REAL, gpu1_mem REAL, gpu1_temp REAL, gpu1_power REAL,
              cpu REAL, disk_r REAL, disk_w REAL,
              PRIMARY KEY (ts, engine)
            );
            CREATE TABLE IF NOT EXISTS logs (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT,
              status TEXT NOT NULL DEFAULT 'recording',
              started_at REAL,
              ended_at REAL,
              engine TEXT
            );
            CREATE TABLE IF NOT EXISTS log_samples (
              log_id INTEGER NOT NULL,
              ts REAL NOT NULL,
              decode REAL, prefill REAL,
              gpu_util REAL, gpu_temp REAL, gpu_power REAL,
              pcie_mb REAL, context_tokens REAL, vram_hit REAL,
              cpu REAL, disk_r REAL, disk_w REAL, ram_gib REAL,
              PRIMARY KEY (log_id, ts)
            );
            """;

    static final List<String> HIST_COLS = List.of("decode", "prefill",
            "gpu0_util", "gpu0_mem", "gpu0_temp", "gpu0_power",
            "gpu1_util", "gpu1_mem", "gpu1_temp", "gpu1_power",
            "cpu", "disk_r", "disk_w",
            "context_tokens", "pcie_mb", "gpu_util", "gpu_temp", "gpu_power",
            "vram_hit", "ram_gib");

    private static final List<String> MIGRATE_COLS = List.of("context_tokens",
            "pcie_mb", "gpu_util", "gpu_temp", "gpu_power", "vram_hit", "ram_gib");

    private static final List<String> COMPARE_COLS = List.of("decode", "prefill",
            "gpu_util", "gpu_temp", "gpu_power", "pcie_mb", "context_tokens",
            "vram_hit", "cpu", "disk_r", "disk_w", "ram_gib");

    private final String path;
    private final Object lock = new Object();
    private Connection db;
    volatile double retentionS;
    private double purgedAt;
    private Long activeLogId;

    public HistoryStore(Map<String, Object> cfg) throws SQLException, java.io.IOException {
        Object dbPath = cfg.get("history_db");
        String p = dbPath != null && !String.valueOf(dbPath).isBlank()
                ? String.valueOf(dbPath)
                : System.getProperty("user.home") + "/.local/share/llm-monitor/history.db";
        java.nio.file.Files.createDirectories(java.nio.file.Path.of(p).getParent());
        this.path = p;
        this.retentionS = ConfigNorm.retentionSeconds(cfg);
        open();
        exec(SCHEMA_SQL);
        migrate();
        ensureDriveColumns(Json.asList(cfg.get("disks")).stream().map(String::valueOf).toList());
        update("DELETE FROM samples WHERE ts < ?", System.currentTimeMillis() / 1000.0 - retentionS);
        purgedAt = System.currentTimeMillis() / 1000.0;
        ResultSet rs = query("SELECT id FROM logs WHERE status='recording' ORDER BY id DESC LIMIT 1");
        activeLogId = rs.next() ? rs.getLong(1) : null;
    }

    private void open() throws SQLException {
        db = DriverManager.getConnection("jdbc:sqlite:" + path);
        exec("PRAGMA journal_mode=WAL");
    }

    private void exec(String sql) throws SQLException {
        try (Statement st = db.createStatement()) {
            for (String part : sql.split(";")) {
                if (!part.isBlank()) {
                    st.execute(part);
                }
            }
        }
    }

    private void update(String sql, Object... vals) throws SQLException {
        try (PreparedStatement ps = db.prepareStatement(sql)) {
            bind(ps, vals);
            ps.executeUpdate();
        }
    }

    private ResultSet query(String sql, Object... vals) throws SQLException {
        PreparedStatement ps = db.prepareStatement(sql);
        bind(ps, vals);
        return ps.executeQuery();
    }

    private static void bind(PreparedStatement ps, Object... vals) throws SQLException {
        for (int i = 0; i < vals.length; i++) {
            Object v = vals[i];
            if (v == null) {
                ps.setNull(i + 1, java.sql.Types.REAL);
            } else if (v instanceof Double d) {
                ps.setDouble(i + 1, d);
            } else if (v instanceof Long l) {
                ps.setLong(i + 1, l);
            } else if (v instanceof Integer n) {
                ps.setInt(i + 1, n);
            } else if (v instanceof Boolean b) {
                ps.setString(i + 1, b ? "1" : "0");
            } else {
                ps.setString(i + 1, String.valueOf(v));
            }
        }
    }

    /** History column for one drive's read/write rate (name sanitized). */
    public static String diskCol(String name, String rw) {
        return "disk_" + rw + "_" + UNSAFE.matcher(String.valueOf(name)).replaceAll("_");
    }

    private void migrate() throws SQLException {
        List<String> cols = tableCols("samples");
        for (String name : MIGRATE_COLS) {
            if (!cols.contains(name)) {
                exec("ALTER TABLE samples ADD COLUMN " + name + " REAL");
                cols.add(name);
            }
        }
        for (String name : HIST_COLS) {
            if (!cols.contains(name)) {
                exec("ALTER TABLE samples ADD COLUMN " + name + " REAL");
                cols.add(name);
            }
        }
        if (!cols.isEmpty() && !cols.contains("engine")) {
            // legacy single-engine table: rebuild with the (ts, engine) primary key
            exec("ALTER TABLE samples RENAME TO samples_legacy");
            StringBuilder ddl = new StringBuilder(
                    "CREATE TABLE samples (ts REAL NOT NULL, engine TEXT NOT NULL DEFAULT ''");
            for (String c : cols) {
                if (!c.equals("ts")) {
                    ddl.append(',').append(c).append(" REAL");
                }
            }
            ddl.append(", PRIMARY KEY (ts, engine))");
            exec(ddl.toString());
            StringBuilder sel = new StringBuilder("INSERT INTO samples (ts, engine");
            StringBuilder from = new StringBuilder("SELECT ts, ''");
            for (String c : cols) {
                if (!c.equals("ts")) {
                    sel.append(',').append(c);
                    from.append(',').append(c);
                }
            }
            exec(sel.append(") ").append(from).append(" FROM samples_legacy").toString());
            exec("DROP TABLE samples_legacy");
        }
    }

    private List<String> tableCols(String table) throws SQLException {
        List<String> out = new ArrayList<>();
        ResultSet rs = query("PRAGMA table_info(" + table + ")");
        while (rs.next()) {
            out.add(rs.getString("name"));
        }
        return out;
    }

    /** Add disk_r_<dev>/disk_w_<dev> columns for every configured drive. */
    public void ensureDriveColumns(List<String> devices) throws SQLException {
        synchronized (lock) {
            List<String> cols = tableCols("samples");
            for (String d : devices) {
                for (String rw : new String[] { "r", "w" }) {
                    String c = diskCol(d, rw);
                    if (!cols.contains(c)) {
                        exec("ALTER TABLE samples ADD COLUMN " + c + " REAL");
                    }
                }
            }
        }
    }

    private void reconnect() throws SQLException {
        try {
            db.close();
        } catch (Exception e) {
            // ignore
        }
        open();
        exec(SCHEMA_SQL);
        migrate();
    }

    public void add(double now, String engineName, EngineState engine,
            List<Map<String, Object>> gpuRows, Map<String, Object> system) throws SQLException {
        Display.HistoryRow hr = Display.historyRow(engine, gpuRows, system);
        List<String> cols = new ArrayList<>();
        cols.add("ts");
        cols.add("engine");
        cols.addAll(HIST_COLS);
        List<Object> vals = new ArrayList<>();
        vals.add(now);
        vals.add(engineName == null ? "" : engineName);
        for (Object v : hr.values()) {
            vals.add(v);
        }
        for (Map<String, Object> d : hr.drives()) {
            String name = String.valueOf(d.get("name"));
            cols.add(diskCol(name, "r"));
            vals.add(d.get("r"));
            cols.add(diskCol(name, "w"));
            vals.add(d.get("w"));
        }
        StringBuilder sql = new StringBuilder("INSERT OR REPLACE INTO samples (");
        sql.append(String.join(", ", cols)).append(") VALUES (");
        sql.append("?,".repeat(cols.size()));
        sql.setLength(sql.length() - 1);
        sql.append(')');
        synchronized (lock) {
            try {
                update(sql.toString(), vals.toArray());
            } catch (SQLException e) {
                reconnect();
                update(sql.toString(), vals.toArray());
            }
            if (now - purgedAt > 3600) {
                update("DELETE FROM samples WHERE ts < ?", now - retentionS);
                purgedAt = now;
            }
        }
    }

    /** Time buckets sized for ~one point per engine sample in the window. */
    public List<Map<String, Object>> series(double window, double pollS, List<Object> drives,
            String engine) throws SQLException {
        pollS = Math.max(0.1, pollS);
        int points = (int) Math.min(1200, Math.max(80, (long) (window / pollS)));
        double bucket = Math.max(pollS, window / points);
        double now = System.currentTimeMillis() / 1000.0;
        StringBuilder baseSel = new StringBuilder(
                "CAST(ts / ? AS INTEGER) * ?, AVG(decode), AVG(prefill),"
                        + " AVG(gpu_util), AVG(gpu0_util),"
                        + " AVG(gpu_temp), AVG(gpu_power),"
                        + " AVG(pcie_mb), AVG(context_tokens), AVG(vram_hit),"
                        + " AVG(cpu), AVG(ram_gib)");
        List<String> dselCols = new ArrayList<>();
        List<String> dselKeys = new ArrayList<>();
        for (Object d : drives == null ? List.<Object>of() : drives) {
            String safe = UNSAFE.matcher(String.valueOf(d)).replaceAll("_");
            dselCols.add("AVG(" + diskCol(String.valueOf(d), "r") + ")");
            dselKeys.add("drives." + safe + ".r");
            dselCols.add("AVG(" + diskCol(String.valueOf(d), "w") + ")");
            dselKeys.add("drives." + safe + ".w");
        }
        StringBuilder sql = new StringBuilder("SELECT ").append(baseSel);
        if (!dselCols.isEmpty()) {
            sql.append(',').append(String.join(",", dselCols));
        }
        sql.append(" FROM samples WHERE ts >= ?");
        if (engine == null || engine.isBlank()) {
            sql.append(" AND engine = ''");
        } else {
            sql.append(" AND engine = ?");
        }
        sql.append(" GROUP BY 1 ORDER BY 1");
        List<Object> params = new ArrayList<>();
        params.add(bucket);
        params.add(bucket);
        params.add(now - window);
        if (engine != null && !engine.isBlank()) {
            params.add(engine.strip());
        }
        List<Map<String, Object>> out = new ArrayList<>();
        synchronized (lock) {
            ResultSet rs = query(sql.toString(), params.toArray());
            while (rs.next()) {
                Map<String, Object> point = new LinkedHashMap<>();
                point.put("t", rs.getDouble(1));
                point.put("decode", nullable(rs, 2));
                point.put("prefill", nullable(rs, 3));
                Double gpuUtil = nullable(rs, 4);
                point.put("gpu_util", gpuUtil != null ? gpuUtil : nullable(rs, 5));
                point.put("gpu_temp", nullable(rs, 6));
                point.put("gpu_power", nullable(rs, 7));
                point.put("pcie_mb", nullable(rs, 8));
                point.put("context_tokens", nullable(rs, 9));
                point.put("vram_hit", nullable(rs, 10));
                point.put("cpu", nullable(rs, 11));
                point.put("ram_gib", nullable(rs, 12));
                for (int i = 0; i < dselKeys.size(); i++) {
                    point.put(dselKeys.get(i), nullable(rs, 13 + i));
                }
                out.add(point);
            }
        }
        return out;
    }

    private static Double nullable(ResultSet rs, int i) throws SQLException {
        double v = rs.getDouble(i);
        return rs.wasNull() ? null : v;
    }

    // ---- log sessions -----------------------------------------------------

    public long logStart(double now, String engineName) throws SQLException {
        synchronized (lock) {
            update("INSERT INTO logs (name, status, started_at, engine)"
                    + " VALUES (NULL, 'recording', ?, ?)", now, engineName);
            ResultSet rs = query("SELECT last_insert_rowid()");
            rs.next();
            activeLogId = rs.getLong(1);
        }
        return activeLogId;
    }

    public void logStop(long logId) throws SQLException {
        synchronized (lock) {
            update("UPDATE logs SET status='stopped', ended_at=?"
                    + " WHERE id=? AND status='recording'",
                    System.currentTimeMillis() / 1000.0, logId);
        }
        if (activeLogId != null && activeLogId == logId) {
            activeLogId = null;
        }
    }

    public String logSave(long logId, String name) throws SQLException {
        name = name == null ? "" : name.strip();
        synchronized (lock) {
            if (name.isEmpty()) {
                ResultSet rs = query("SELECT COUNT(*) FROM logs");
                rs.next();
                name = "Log " + (rs.getLong(1) + 1);
            }
            update("UPDATE logs SET name=?, status='saved' WHERE id=?", name, logId);
        }
        return name;
    }

    public void logDelete(long logId) throws SQLException {
        synchronized (lock) {
            update("DELETE FROM log_samples WHERE log_id=?", logId);
            update("DELETE FROM logs WHERE id=?", logId);
        }
        if (activeLogId != null && activeLogId == logId) {
            activeLogId = null;
        }
    }

    public List<Map<String, Object>> logList() throws SQLException {
        List<Map<String, Object>> out = new ArrayList<>();
        synchronized (lock) {
            ResultSet rs = query("SELECT l.id, l.name, l.status, l.started_at, l.ended_at,"
                    + " l.engine, COUNT(s.ts)"
                    + " FROM logs l LEFT JOIN log_samples s ON s.log_id=l.id"
                    + " GROUP BY l.id ORDER BY l.started_at DESC");
            while (rs.next()) {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("id", rs.getLong(1));
                row.put("name", rs.getString(2));
                row.put("status", rs.getString(3));
                row.put("started_at", nullable(rs, 4));
                row.put("ended_at", nullable(rs, 5));
                row.put("engine", rs.getString(6));
                row.put("samples", rs.getLong(7));
                out.add(row);
            }
        }
        return out;
    }

    public Map<String, Object> activeLog() throws SQLException {
        Long lid = activeLogId;
        if (lid == null) {
            return null;
        }
        Map<String, Object> row;
        synchronized (lock) {
            ResultSet rs = query("SELECT id, name, started_at, engine FROM logs WHERE id=?", lid);
            if (!rs.next()) {
                row = null;
            } else {
                row = new LinkedHashMap<>();
                row.put("id", rs.getLong(1));
                row.put("name", rs.getString(2));
                row.put("started_at", nullable(rs, 3));
                row.put("engine", rs.getString(4));
            }
        }
        if (row == null) {
            activeLogId = null;
            return null;
        }
        return row;
    }

    /** Append one sample to the running log, if any. */
    public void logTick(double now, Map<String, Object> disp) throws SQLException {
        Long lid = activeLogId;
        if (lid == null) {
            return;
        }
        Map<String, Object> gpu = Json.asMap(disp.get("gpu"));
        List<Object> drives = Json.asList(disp.get("drives"));
        Double diskR = null;
        Double diskW = null;
        double sr = 0;
        boolean anyR = false;
        double sw = 0;
        boolean anyW = false;
        for (Object d : drives) {
            Map<String, Object> dm = Json.asMap(d);
            Double r = Json.dbl(dm.get("r"));
            if (r != null) {
                sr += r;
                anyR = true;
            }
            Double w = Json.dbl(dm.get("w"));
            if (w != null) {
                sw += w;
                anyW = true;
            }
        }
        if (anyR) {
            diskR = sr;
        }
        if (anyW) {
            diskW = sw;
        }
        Double hit = Json.dbl(disp.get("hit_rate"));
        String sql = "INSERT OR REPLACE INTO log_samples"
                + " (log_id, ts, decode, prefill, gpu_util, gpu_temp, gpu_power,"
                + " pcie_mb, context_tokens, vram_hit, cpu, disk_r, disk_w,"
                + " ram_gib) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
        Object[] row = new Object[] {
                lid, now,
                disp.get("decode_tok_s"), disp.get("prefill_tok_s"),
                gpu.get("util"), gpu.get("temp"), gpu.get("power"),
                disp.get("pcie_mb_s"), disp.get("context_used"),
                hit != null ? hit * 100.0 : null,
                disp.get("cpu_pct"), diskR, diskW, disp.get("ram_gib"),
        };
        synchronized (lock) {
            try {
                update(sql, row);
            } catch (SQLException e) {
                reconnect();
                update(sql, row);
            }
        }
    }

    /** Per-log averages over every tracked metric, for the compare view. */
    public List<Map<String, Object>> logCompare(List<Long> ids) throws SQLException {
        StringBuilder avg = new StringBuilder();
        for (String c : COMPARE_COLS) {
            if (!avg.isEmpty()) {
                avg.append(',');
            }
            avg.append("AVG(").append(c).append(')');
        }
        List<Map<String, Object>> out = new ArrayList<>();
        synchronized (lock) {
            for (Long lid : ids) {
                Map<String, Object> meta;
                try (ResultSet rs = query("SELECT name, started_at, ended_at, engine FROM logs"
                        + " WHERE id=?", lid)) {
                    if (!rs.next()) {
                        continue;
                    }
                    meta = new LinkedHashMap<>();
                    meta.put("name", rs.getString(1));
                    meta.put("started_at", nullable(rs, 2));
                    meta.put("ended_at", nullable(rs, 3));
                    meta.put("engine", rs.getString(4));
                }
                long n;
                Map<String, Double> vals = new LinkedHashMap<>();
                try (ResultSet rs = query("SELECT COUNT(*), " + avg + " FROM log_samples WHERE log_id=?",
                        lid)) {
                    rs.next();
                    n = rs.getLong(1);
                    for (int i = 0; i < COMPARE_COLS.size(); i++) {
                        vals.put(COMPARE_COLS.get(i), nullable(rs, i + 2));
                    }
                }
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("id", lid);
                row.put("name", meta.get("name"));
                row.put("engine", meta.get("engine"));
                row.put("started_at", meta.get("started_at"));
                Double started = (Double) meta.get("started_at");
                Double ended = (Double) meta.get("ended_at");
                row.put("duration_s", (ended != null ? ended
                        : System.currentTimeMillis() / 1000.0) - (started == null ? 0 : started));
                row.put("samples", n);
                row.put("values", vals);
                out.add(row);
            }
        }
        return out;
    }

    public void close() {
        synchronized (lock) {
            try {
                db.close();
            } catch (SQLException e) {
                // ignore
            }
        }
    }
}