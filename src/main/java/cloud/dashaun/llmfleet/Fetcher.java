package cloud.dashaun.llmfleet;

import java.util.Map;

/**
 * Engine HTTP access, injectable so adapters can be tested against fakes.
 * Mirrors Python's {@code http_get(url, timeout=3, as_json=True)}.
 */
public interface Fetcher {

    /**
     * GET {@code url}. Returns parsed JSON (Map/List/...) when {@code asJson},
     * the raw body otherwise. Throws on any transport or parse failure.
     */
    Object get(String url, double timeoutSeconds, boolean asJson) throws Exception;

    /**
     * GET {@code url} with extra request headers (e.g. a Bearer token for
     * keyed vLLM deployments). Default ignores the headers.
     */
    default Object get(String url, double timeoutSeconds, boolean asJson,
            Map<String, String> headers) throws Exception {
        return get(url, timeoutSeconds, asJson);
    }
}