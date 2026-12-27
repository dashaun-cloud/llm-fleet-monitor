package cloud.dashaun.llmfleet;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Map;

/** Real HTTP fetcher used by the adapters in production. */
public final class HttpUtil implements Fetcher {

    private final HttpClient client;

    public HttpUtil() {
        this.client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(3))
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();
    }

    @Override
    public Object get(String url, double timeoutSeconds, boolean asJson) throws Exception {
        return get(url, timeoutSeconds, asJson, Map.of());
    }

    @Override
    public Object get(String url, double timeoutSeconds, boolean asJson,
            Map<String, String> headers) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(url))
                .timeout(Duration.ofMillis((long) (timeoutSeconds * 1000)))
                .header("User-Agent", "llm-monitor/" + LlmFleetMonitorApplication.VERSION);
        if (headers != null) {
            for (Map.Entry<String, String> h : headers.entrySet()) {
                builder.header(h.getKey(), h.getValue());
            }
        }
        HttpRequest request = builder.GET().build();
        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
        String body = response.body() == null ? "" : response.body();
        return asJson ? Json.parse(body) : body;
    }
}