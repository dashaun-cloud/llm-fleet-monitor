package ai.dashaun.llmmonitor;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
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
                    {"engines":[{"name":"e1","type":"llamacpp","url":"http://127.0.0.1:1"}],
                     "history_db":"%s"}
                    """.formatted(DIR.resolve("h.db")));
            System.setProperty("llmmonitor.config", cfg.toString());
        } catch (Exception e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    @Autowired
    MockMvc mvc;

    @Test
    void pageRendersDashboardSkeleton() throws Exception {
        mvc.perform(get("/"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .content().string(org.hamcrest.Matchers.containsString("id=\"hex-wrap\"")))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .content().string(org.hamcrest.Matchers.containsString("LLM Monitor")))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers
                        .content().string(org.hamcrest.Matchers.containsString("id=\"eng-tabs\"")));
    }

    @Test
    void stateHistoryAndConfig() throws Exception {
        mvc.perform(get("/api/state"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(LlmMonitorApplication.VERSION))
                .andExpect(jsonPath("$.engines.length()").value(1))
                .andExpect(jsonPath("$.display_engine").value("e1"))
                .andExpect(jsonPath("$.engines[0].display.engine_name").exists());
        mvc.perform(get("/api/history").param("window", "garbage"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.window").value(60));
        mvc.perform(get("/api/config"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.writable").value(true));
    }

    @Test
    void configPostRoundTrips() throws Exception {
        // the JS client always posts the full config, engines included
        mvc.perform(post("/api/config")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"config\":{\"poll_interval_s\":3,"
                                + "\"engines\":[{\"name\":\"e1\",\"type\":\"llamacpp\",\"url\":\"http://127.0.0.1:1\"}]}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.config.poll_interval_s").value(3.0));
    }

    @Test
    void logSessionLifecycle() throws Exception {
        mvc.perform(post("/api/log/start"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.log.id").exists());
        mvc.perform(post("/api/log/stop").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":1}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true));
        mvc.perform(post("/api/log/save").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":1,\"name\":\"rest log\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("rest log"));
        mvc.perform(get("/api/logs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.logs[0].name").value("rest log"))
                .andExpect(jsonPath("$.logs[0].status").value("saved"));
        mvc.perform(get("/api/log/compare").param("ids", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.logs.length()").value(1));
        mvc.perform(post("/api/log/discard").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":1}"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/logs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.logs.length()").value(0));
    }
}