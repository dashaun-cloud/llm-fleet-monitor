package ai.dashaun.llmmonitor;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.servlet.View;

import ai.dashaun.llmmonitor.ui.DashboardPage;

/** Serves the dashboard document rendered by the Kotlin Compose HTML page. */
@Controller
public class PageController {

    @GetMapping({ "/", "/index.html" })
    public View index() {
        return DashboardPage.dashboardView();
    }
}