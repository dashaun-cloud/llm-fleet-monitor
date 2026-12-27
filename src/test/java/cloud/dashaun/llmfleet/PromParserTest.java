package cloud.dashaun.llmfleet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

class PromParserTest {

    @Test
    void sumsLabeledAndUnlabeledSamples() {
        String text = """
                # comment line
                seppia_live_decode_tok_s{model="x"} 42.5
                seppia_live_decode_tok_s 1.5
                seppia_requests_running 2
                missing_metric_here
                """;
        Map<String, List<PromParser.Sample>> m = PromParser.parse(text);
        assertEquals(44.0, PromParser.sum(m, "seppia_live_decode_tok_s"));
        assertEquals(2.0, PromParser.sum(m, "seppia_requests_running"));
        assertEquals(0.0, PromParser.sum(m, "absent"));
        assertNull(PromParser.first(m, "absent"));
    }
}