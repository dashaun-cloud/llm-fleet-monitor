package cloud.dashaun.llmfleet;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * JSON helpers mirroring the Python monitor's dict-first style: parse engine
 * responses into plain Java objects (Map/List/String/Number/Boolean/null) and
 * give adapters Python-like accessors with defaults.
 */
public final class Json {

    private static final ObjectMapper MAPPER = JsonMapper.builder().build();

    private Json() {
    }

    public static ObjectMapper mapper() {
        return MAPPER;
    }

    /** Parse JSON text into plain Java objects; throws on invalid JSON. */
    public static Object parse(String json) {
        return MAPPER.readValue(json, Object.class);
    }

    /** Serialize any state object to JSON. */
    public static String write(Object value) {
        return MAPPER.writeValueAsString(value);
    }

    public static JsonNode tree(String json) {
        return MAPPER.readTree(json);
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> asMap(Object value) {
        return value instanceof Map<?, ?> m ? (Map<String, Object>) m : Collections.emptyMap();
    }

    @SuppressWarnings("unchecked")
    public static List<Object> asList(Object value) {
        return value instanceof List<?> l ? (List<Object>) l : Collections.emptyList();
    }

    public static String str(Object value, String def) {
        return value == null ? def : String.valueOf(value);
    }

    /** Python {@code float(x)}: accepts numbers and numeric strings, else null. */
    public static Double dbl(Object value) {
        if (value instanceof Number n) {
            return n.doubleValue();
        }
        if (value instanceof String s) {
            try {
                return Double.parseDouble(s.trim());
            } catch (NumberFormatException e) {
                return null;
            }
        }
        return null;
    }

    /** Python {@code int(x)} truncation toward zero. */
    public static Long toLong(Object value) {
        Double d = dbl(value);
        return d == null ? null : (long) Math.floor(d);
    }

    public static Integer intg(Object value) {
        Long l = toLong(value);
        return l == null ? null : l.intValue();
    }

    public static Boolean bool(Object value) {
        if (value instanceof Boolean b) {
            return b;
        }
        if (value instanceof String s) {
            return "true".equalsIgnoreCase(s) || "1".equals(s);
        }
        return null;
    }

    /** Deep-copy a parsed structure into mutable maps/lists (Python dict(x, ...) style). */
    @SuppressWarnings("unchecked")
    public static Map<String, Object> copyMap(Map<String, Object> source) {
        return new LinkedHashMap<>((Map<String, Object>) source);
    }

    public static List<Object> newList() {
        return new ArrayList<>();
    }
}