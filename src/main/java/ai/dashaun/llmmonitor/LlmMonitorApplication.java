package ai.dashaun.llmmonitor;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;

/**
 * Unified LLM engine monitor: Spring Boot entry point. Mirrors the Python
 * {@code main()}: {@code --config} (default config.json beside the working
 * directory), {@code --port}/{@code --host} overrides, and {@code --once} to
 * print the state JSON and exit.
 */
@SpringBootApplication
public class LlmMonitorApplication {

    public static final String VERSION = "0.1.657";

    public static void main(String[] args) throws Exception {
        String configPath = "config.json";
        Integer port = null;
        String host = null;
        boolean once = false;
        boolean noBrowser = false;
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--config" -> configPath = args[++i];
                case "--port" -> port = Integer.parseInt(args[++i]);
                case "--host" -> host = args[++i];
                case "--once" -> once = true;
                case "--no-browser" -> noBrowser = true;
                default -> {
                    // ignore unknown args, like a permissive CLI
                }
            }
        }
        Map<String, Object> cfg = loadConfig(Path.of(configPath), port, host);
        if (once) {
            HistoryStore store = new HistoryStore(cfg);
            Monitor mon = new Monitor(cfg, Path.of(configPath).toAbsolutePath().toString(), store);
            mon.refresh();
            System.out.println(Json.mapper().writerWithDefaultPrettyPrinter()
                    .writeValueAsString(mon.get()));
            store.close();
            return;
        }
        int listenPort = port != null ? port : (int) Json.dbl(cfg.get("listen_port") != null
                ? cfg.get("listen_port") : 0).intValue();
        String listenHost = host != null ? host
                : Json.str(cfg.get("listen_host"), "0.0.0.0").strip();
        if (listenHost.isEmpty()) {
            listenHost = "0.0.0.0";
        }
        System.setProperty("server.port", String.valueOf(listenPort));
        System.setProperty("server.address", listenHost);
        System.setProperty("llmmonitor.config", Path.of(configPath).toAbsolutePath().toString());
        // Open the browser at the bound port unless suppressed by flag or config.
        Object ob = cfg.get("open_browser");
        boolean openBrowser = !noBrowser && (ob == null || !Boolean.FALSE.equals(ob));
        System.setProperty("llmmonitor.open_browser", String.valueOf(openBrowser));
        ConfigurableApplicationContext ctx = SpringApplication.run(LlmMonitorApplication.class, args);
        // listen_port 0 lets the OS pick a free port; report the one actually bound.
        Integer bound = ctx.getEnvironment().getProperty("local.server.port", Integer.class);
        int reportPort = bound != null ? bound : listenPort;
        System.out.printf("llm-monitor %s listening on %s:%d (%d engine(s) configured)%n",
                VERSION, listenHost, reportPort,
                Json.asList(cfg.get("engines")).size());
        // Publish the bound port so the user and other tools can find the
        // running instance without parsing logs or guessing the ephemeral port.
        try {
            Path portFile = Path.of(System.getProperty("user.home"),
                    ".local/share/llm-monitor/port");
            Files.createDirectories(portFile.getParent());
            Files.writeString(portFile, String.valueOf(reportPort));
        } catch (Exception e) {
            // convenience file; never fail startup over it
        }
        if (openBrowser) {
            // Clickable link (OSC 8) for terminals that support it, so the user
            // can re-open the dashboard without hunting for the ephemeral port.
            String url = "http://localhost:" + reportPort;
            System.out.printf("\u001B]8;;%s\u0007Open dashboard: %s\u001B]8;;\u0007%n", url, url);
        }
    }

    static Map<String, Object> loadConfig(Path path, Integer port, String host) throws Exception {
        Map<String, Object> cfg;
        if (Files.isRegularFile(path)) {
            Object raw = Json.parse(Files.readString(path));
            cfg = ConfigNorm.normalizeMonitorConfig(raw);
        } else {
            // No config file: come up with no engines instead of crashing, so the
            // dashboard still serves (engines can be added from the settings UI).
            cfg = new LinkedHashMap<>();
            cfg.put("engines", List.of());
        }
        if (port != null) {
            cfg.put("listen_port", port);
        }
        if (host != null) {
            cfg.put("listen_host", host);
        }
        return cfg;
    }

    @Bean
    public Monitor monitor() throws Exception {
        Path path = Path.of(System.getProperty("llmmonitor.config", "config.json"));
        Map<String, Object> cfg = loadConfig(path, null, null);
        HistoryStore store = new HistoryStore(cfg);
        Monitor mon = new Monitor(cfg, path.toAbsolutePath().toString(), store);
        Thread t = new Thread(mon::run, "llm-monitor");
        t.setDaemon(true);
        t.start();
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            mon.stop();
            store.close();
        }));
        return mon;
    }
}