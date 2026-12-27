package cloud.dashaun.llmfleet;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;

/**
 * Fleet LLM monitor: Spring Boot entry point. {@code --config} (default
 * config.json beside the working directory), {@code --port}/{@code --host}
 * overrides, {@code --once} to print the state JSON and exit. Honors the
 * Cloud Foundry {@code PORT} environment variable and {@code LLM_FLEET_CONFIG}
 * JSON config (with ${ENV_VAR} placeholders resolved), and never opens a
 * browser inside Cloud Foundry.
 */
@SpringBootApplication
public class LlmFleetMonitorApplication {

    public static final String VERSION = "0.1.661";

    private static final Pattern ENV_REF = Pattern.compile("\\$\\{([A-Za-z_][A-Za-z0-9_]*)}");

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
        Integer envPort = envPort();
        Map<String, Object> cfg = loadConfig(Path.of(configPath),
                port != null ? port : envPort, host);
        if (once) {
            Monitor mon = new Monitor(cfg);
            mon.refresh();
            System.out.println(Json.mapper().writerWithDefaultPrettyPrinter()
                    .writeValueAsString(mon.get()));
            return;
        }
        int listenPort = port != null ? port : (envPort != null ? envPort
                : (int) Json.dbl(cfg.get("listen_port") != null
                        ? cfg.get("listen_port") : 0).intValue());
        String listenHost = host != null ? host
                : Json.str(cfg.get("listen_host"), "0.0.0.0").strip();
        if (listenHost.isEmpty()) {
            listenHost = "0.0.0.0";
        }
        System.setProperty("server.port", String.valueOf(listenPort));
        System.setProperty("server.address", listenHost);
        System.setProperty("llmfleet.config", Path.of(configPath).toAbsolutePath().toString());
        // Open the browser at the bound port unless suppressed by flag, config,
        // or running in Cloud Foundry (where PORT/VCAP_APPLICATION are injected).
        boolean inCf = envPort != null || System.getenv("VCAP_APPLICATION") != null;
        Object ob = cfg.get("open_browser");
        boolean openBrowser = !noBrowser && !inCf && (ob == null || !Boolean.FALSE.equals(ob));
        System.setProperty("llmfleet.open_browser", String.valueOf(openBrowser));
        ConfigurableApplicationContext ctx = SpringApplication.run(LlmFleetMonitorApplication.class, args);
        // listen_port 0 lets the OS pick a free port; report the one actually bound.
        Integer bound = ctx.getEnvironment().getProperty("local.server.port", Integer.class);
        int reportPort = bound != null ? bound : listenPort;
        System.out.printf("llm-fleet-monitor %s listening on %s:%d (%d engine(s) configured)%n",
                VERSION, listenHost, reportPort,
                Json.asList(cfg.get("engines")).size());
        // Publish the bound port so the user and other tools can find the
        // running instance without parsing logs or guessing the ephemeral port.
        try {
            Path portFile = Path.of(System.getProperty("user.home"),
                    ".local/share/llm-fleet-monitor/port");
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

    private static Integer envPort() {
        String raw = System.getenv("PORT");
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            int p = Integer.parseInt(raw.strip());
            return p > 0 ? p : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    static Map<String, Object> loadConfig(Path path, Integer port, String host) throws Exception {
        Object raw = null;
        String envConfig = System.getenv("LLM_FLEET_CONFIG");
        if (envConfig != null && !envConfig.isBlank()) {
            raw = Json.parse(envConfig);
        } else if (Files.isRegularFile(path)) {
            raw = Json.parse(Files.readString(path));
        }
        Map<String, Object> cfg;
        if (raw != null) {
            cfg = ConfigNorm.normalizeMonitorConfig(resolveEnv(raw));
        } else {
            // No config: come up with no engines instead of crashing.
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

    /** Resolves ${NAME} placeholders in config strings from the environment. */
    static Object resolveEnv(Object value) {
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<?, ?> e : map.entrySet()) {
                out.put(String.valueOf(e.getKey()), resolveEnv(e.getValue()));
            }
            return out;
        }
        if (value instanceof List<?> list) {
            List<Object> out = new ArrayList<>();
            for (Object item : list) {
                out.add(resolveEnv(item));
            }
            return out;
        }
        if (value instanceof String s && s.contains("${")) {
            Matcher m = ENV_REF.matcher(s);
            StringBuilder sb = new StringBuilder();
            while (m.find()) {
                String replacement = System.getenv(m.group(1));
                m.appendReplacement(sb, Matcher.quoteReplacement(replacement == null ? "" : replacement));
            }
            m.appendTail(sb);
            return sb.toString();
        }
        return value;
    }

    @Bean
    public Monitor monitor() throws Exception {
        Path path = Path.of(System.getProperty("llmfleet.config", "config.json"));
        Map<String, Object> cfg = loadConfig(path, null, null);
        Monitor mon = new Monitor(cfg);
        Thread t = new Thread(mon::run, "llm-fleet-monitor");
        t.setDaemon(true);
        t.start();
        Runtime.getRuntime().addShutdownHook(new Thread(mon::stop));
        return mon;
    }
}
