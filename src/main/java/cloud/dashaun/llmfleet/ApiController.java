package cloud.dashaun.llmfleet;

import java.util.Map;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The only endpoint the fleet dashboard polls: the live state of every engine.
 * History lives in the LGTM stack, so there is no history or log API here.
 */
@RestController
public class ApiController {

    private final Monitor monitor;

    public ApiController(Monitor monitor) {
        this.monitor = monitor;
    }

    @GetMapping("/api/state")
    public ResponseEntity<Map<String, Object>> state() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(monitor.get());
    }
}
