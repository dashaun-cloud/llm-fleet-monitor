package ai.dashaun.llmmonitor;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

class HistoryStoreTest {

    @Test
    void samplesSeriesAndLogLifecycle() throws Exception {
        Path dir = Files.createTempDirectory("llm-hist");
        HistoryStore store = new HistoryStore(Map.of(
                "history_db", dir.resolve("h.db").toString(),
                "poll_interval_s", 0.5));
        try {
            EngineState e = new EngineState();
            e.online = true;
            e.type = "llamacpp";
            e.speed.decodeTokS = 10.0;
            e.speed.prefillTokS = 100.0;
            Map<String, Object> system = Map.of("cpu", 1.0, "drives", List.of());
            // series() buckets around the current wall clock, so sample relative to now
            double t0 = System.currentTimeMillis() / 1000.0 - 5;
            for (int i = 0; i < 5; i++) {
                store.add(t0 + i, "eng", e, List.of(), system);
            }
            List<Map<String, Object>> pts = store.series(60, 0.5, List.of(), "eng");
            assertFalse(pts.isEmpty());
            assertNotNull(pts.get(0).get("decode"));
            // the empty-tag headline view sees only lead-engine rows
            assertTrue(store.series(60, 0.5, List.of(), "").isEmpty());

            // a second engine gets its own rows; the engine filter separates them
            EngineState e2 = new EngineState();
            e2.online = true;
            e2.type = "vllm";
            e2.speed.decodeTokS = 40.0;
            for (int i = 0; i < 5; i++) {
                store.add(t0 + i, "other", e2, null, null);
            }
            List<Map<String, Object>> ptsEng = store.series(60, 0.5, List.of(), "other");
            assertFalse(ptsEng.isEmpty());
            assertEquals(40.0, (Double) ptsEng.get(0).get("decode"), 0.001);
            assertEquals(5, pts.size());
            assertEquals(5, ptsEng.size());

            long id = store.logStart(t0, "eng");
            store.logTick(t0 + 1, Map.of("decode", 5.0, "prefill", 50.0));
            store.logTick(t0 + 2, Map.of("decode", 7.0, "prefill", 50.0));
            store.logStop(id);
            assertEquals("my log", store.logSave(id, "my log"));

            List<Map<String, Object>> logs = store.logList();
            assertEquals(1, logs.size());
            assertEquals("saved", logs.get(0).get("status"));
            assertEquals(2L, logs.get(0).get("samples"));

            List<Map<String, Object>> cmp = store.logCompare(List.of(id));
            assertEquals(1, cmp.size());
            assertEquals(2L, cmp.get(0).get("samples"));

            store.logDelete(id);
            assertTrue(store.logList().isEmpty());
        } finally {
            store.close();
        }
    }

    @Test
    void blankLogNameGetsDefault() throws Exception {
        Path dir = Files.createTempDirectory("llm-hist");
        HistoryStore store = new HistoryStore(Map.of(
                "history_db", dir.resolve("h.db").toString()));
        try {
            long id = store.logStart(100.0, "");
            store.logStop(id);
            // Python names it "Log %d" % (count+1), and the active log counts itself
            assertEquals("Log 2", store.logSave(id, "  "));
        } finally {
            store.close();
        }
    }

    @Test
    void legacySingleEngineTableMigrates() throws Exception {
        Path dir = Files.createTempDirectory("llm-hist");
        Path db = dir.resolve("old.db");
        try (java.sql.Connection c = java.sql.DriverManager.getConnection("jdbc:sqlite:" + db)) {
            c.createStatement().execute(
                    "CREATE TABLE samples (ts REAL PRIMARY KEY, decode REAL, prefill REAL)");
            double t0 = System.currentTimeMillis() / 1000.0 - 3;
            c.createStatement().execute(
                    "INSERT INTO samples (ts, decode) VALUES (" + t0 + ", 12.5)");
        }
        HistoryStore store = new HistoryStore(Map.of(
                "history_db", db.toString()));
        try {
            List<Map<String, Object>> pts = store.series(60, 0.5, List.of(), "");
            assertEquals(1, pts.size());
            assertEquals(12.5, (Double) pts.get(0).get("decode"), 0.001);
        } finally {
            store.close();
        }
    }
}