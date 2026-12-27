package cloud.dashaun.llmfleet;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)
@AutoConfigureMockMvc
class ApiRestTest {

    private static final Path DIR;

    static {
        try {
            DIR = Files.createTempDirectory("llm-rest");
            Path cfg = DIR.resolve("config.json");
            Files.writeString(cfg, """
                    {"engines":[{"name":"e1","type":"llamacpp","url":"http://127.0.0.1:1"}]}
                    """);
            System.setProperty("llmfleet.config", cfg.toString());
        } catch (Exception e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    @Autowired
    MockMvc mvc;

    @Test
    void pageRendersFleetSkeleton() throws Exception {
        mvc.perform(get("/"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .content().string(org.hamcrest.Matchers.containsString("id=\"fleet\"")))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .content().string(org.hamcrest.Matchers.containsString("LLM Monitor")))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .content().string(org.hamcrest.Matchers.containsString("/web/fleet.js")));
    }

    @Test
    void stateCarriesPerEngineDisplayAndStreams() throws Exception {
        mvc.perform(get("/api/state"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(LlmFleetMonitorApplication.VERSION))
                .andExpect(jsonPath("$.engines.length()").value(1))
                .andExpect(jsonPath("$.display_engine").value("e1"))
                .andExpect(jsonPath("$.engines[0].display.engine_name").exists())
                .andExpect(jsonPath("$.engines[0].display.streams").isArray())
                .andExpect(jsonPath("$.engines[0].display.streams_exposed").exists());
    }
}
