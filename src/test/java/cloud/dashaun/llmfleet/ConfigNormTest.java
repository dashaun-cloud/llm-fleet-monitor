package cloud.dashaun.llmfleet;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

class ConfigNormTest {

    @Test
    void pollIntervalClamps() {
        assertEquals(0.25, ConfigNorm.pollIntervalS(Map.of()));
        assertEquals(0.1, ConfigNorm.pollIntervalS(Map.of("poll_interval_s", 0.01)));
        assertEquals(60.0, ConfigNorm.pollIntervalS(Map.of("poll_interval_s", 120)));
        assertEquals(2.0, ConfigNorm.pollIntervalS(Map.of("poll_interval_s", 2)));
    }

    @Test
    void backgroundPollIntervalClamps() {
        assertEquals(2.0, ConfigNorm.backgroundPollS(Map.of()));
        assertEquals(0.5, ConfigNorm.backgroundPollS(Map.of("background_poll_interval_s", 0.1)));
        assertEquals(60.0, ConfigNorm.backgroundPollS(Map.of("background_poll_interval_s", 90)));
        assertEquals(5.0, ConfigNorm.backgroundPollS(Map.of("background_poll_interval_s", 5)));
    }

    @Test
    void retentionDefaultsAndMinimum() {
        assertEquals(72 * 3600.0, ConfigNorm.retentionSeconds(Map.of()));
        assertEquals(3600.0, ConfigNorm.retentionSeconds(Map.of("retention_hours", 0.5)));
        assertEquals(48 * 3600.0, ConfigNorm.retentionSeconds(Map.of("retention_hours", 48)));
    }

    @Test
    void uiRefreshClamps() {
        assertEquals(500, ConfigNorm.uiRefreshMs(Map.of(), 0.5));
        assertEquals(100, ConfigNorm.uiRefreshMs(Map.of("ui_refresh_ms", 10), 0.5));
        assertEquals(5000, ConfigNorm.uiRefreshMs(Map.of("ui_refresh_ms", 9999), 0.5));
    }

    @Test
    void uiNormalizationFallsBackToDefaults() {
        Map<String, Object> ui = ConfigNorm.normalizeUi(Map.of("ui",
                Map.of("theme", "nope",
                        "default_chart_window_s", 123,
                        "temp_unit", "F",
                        "hex_idle_prefill", "weird")));
        assertEquals("aurora", ui.get("theme"));
        assertEquals(60, ui.get("default_chart_window_s"));
        assertEquals(60, ConfigNorm.normalizeUi(Map.of()).get("default_chart_window_s"));
        assertEquals("fahrenheit", ui.get("temp_unit"));
        assertEquals("fadescan", ui.get("hex_idle_prefill"));
        assertEquals("standard", ui.get("dashboard_mode"));
    }

    @Test
    void disksListStripsBlanks() {
        assertEquals(List.of("nvme0n1", "sda"),
                ConfigNorm.disksList(Map.of("disks", List.of("nvme0n1", " sda ", ""))));
        assertEquals(List.of(), ConfigNorm.disksList(Map.of()));
    }
}