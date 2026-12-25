package ai.dashaun.llmmonitor;

import java.awt.Desktop;
import java.net.URI;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/**
 * Opens the default browser at the bound port once the web server is up. The
 * listen port is ephemeral (listen_port 0), so this reads local.server.port
 * after ApplicationReadyEvent rather than a fixed value. Enabled only when
 * main() set llmmonitor.open_browser=true (the default there); --no-browser or
 * open_browser=false suppress it. Tries the AWT Desktop first, then falls back
 * to the platform {@code open}/{@code xdg-open} helper, because a JVM forked by
 * a build tool often reports the Desktop unsupported even on a real desktop.
 */
@Component
public class BrowserOpener {

    private static final Logger log = LoggerFactory.getLogger(BrowserOpener.class);

    private final Environment env;

    public BrowserOpener(Environment env) {
        this.env = env;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onReady() {
        if (!"true".equals(System.getProperty("llmmonitor.open_browser", "false"))) {
            return;
        }
        Integer port = env.getProperty("local.server.port", Integer.class);
        if (port == null || port <= 0) {
            return;
        }
        URI uri = URI.create("http://localhost:" + port);
        if (browseWithDesktop(uri)) {
            log.info("opened browser at {}", uri);
            return;
        }
        if (browseWithHelper(uri)) {
            log.info("opened browser at {} via platform helper", uri);
            return;
        }
        // headless or no browser: the listening line already reports the port
        log.debug("could not open browser for {}", uri);
    }

    private boolean browseWithDesktop(URI uri) {
        try {
            if (Desktop.isDesktopSupported()
                    && Desktop.getDesktop().isSupported(Desktop.Action.BROWSE)) {
                Desktop.getDesktop().browse(uri);
                return true;
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean browseWithHelper(URI uri) {
        String os = System.getProperty("os.name", "").toLowerCase();
        String[] cmd = os.contains("mac") || os.contains("darwin")
                ? new String[]{"/usr/bin/open", uri.toString()}
                : new String[]{"xdg-open", uri.toString()};
        try {
            Process p = new ProcessBuilder(cmd).start();
            p.waitFor();
            return p.exitValue() == 0;
        } catch (Exception e) {
            return false;
        }
    }
}