package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Prometheus text exposition parsing for the seppia adapter. */
public final class PromParser {

    private static final Pattern PROM_LINE =
            Pattern.compile("^([a-zA-Z_:][a-zA-Z0-9_:]*(?:\\{[^}]*\\})?)\\s+(\\S+)$");
    private static final Pattern PROM_LABEL =
            Pattern.compile("([a-zA-Z_][a-zA-Z0-9_]*)=\"([^\"]*)\"");

    private PromParser() {
    }

    /** One parsed sample: label map plus value. */
    public record Sample(Map<String, String> labels, double value) {
    }

    /** -> {metric_name: [(labels, value), ...]} */
    public static Map<String, List<Sample>> parse(String text) {
        Map<String, List<Sample>> out = new LinkedHashMap<>();
        for (String raw : text.split("\n")) {
            String line = raw.strip();
            if (line.isEmpty() || line.startsWith("#")) {
                continue;
            }
            Matcher m = PROM_LINE.matcher(line);
            if (!m.matches()) {
                continue;
            }
            double val;
            try {
                val = Double.parseDouble(m.group(2));
            } catch (NumberFormatException e) {
                continue;
            }
            String lhs = m.group(1);
            String name = lhs;
            Map<String, String> labels = new LinkedHashMap<>();
            int brace = lhs.indexOf('{');
            if (brace >= 0) {
                name = lhs.substring(0, brace);
                Matcher lm = PROM_LABEL.matcher(lhs);
                while (lm.find()) {
                    labels.put(lm.group(1), lm.group(2));
                }
            }
            out.computeIfAbsent(name, k -> new ArrayList<>()).add(new Sample(labels, val));
        }
        return out;
    }

    public static double sum(Map<String, List<Sample>> metrics, String name) {
        List<Sample> lst = metrics.get(name);
        if (lst == null) {
            return 0;
        }
        double total = 0;
        for (Sample s : lst) {
            total += s.value();
        }
        return total;
    }

    public static Double first(Map<String, List<Sample>> metrics, String name) {
        List<Sample> lst = metrics.get(name);
        return (lst == null || lst.isEmpty()) ? null : lst.get(0).value();
    }
}