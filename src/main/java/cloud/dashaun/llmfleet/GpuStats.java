package cloud.dashaun.llmfleet;

import java.io.File;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/** Engine-independent GPU stats via nvidia-smi, plus host capabilities. */
public final class GpuStats {

    private GpuStats() {
    }

    /** Features that depend on the monitor host OS, not the LLM engine. */
    public static Map<String, Object> monitorCapabilities() {
        String os = System.getProperty("os.name", "").toLowerCase();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("host_cpu_disk", os.startsWith("linux"));
        return out;
    }

    private static String nvidiaSmiExe() {
        String path = System.getenv("PATH");
        if (path != null) {
            for (String dir : path.split(File.pathSeparator)) {
                File cand = new File(dir, "nvidia-smi");
                if (cand.isFile() && cand.canExecute()) {
                    return cand.getAbsolutePath();
                }
            }
        }
        if (System.getProperty("os.name", "").toLowerCase().startsWith("win")) {
            String programFiles = System.getenv().getOrDefault("ProgramFiles", "C:\\Program Files");
            for (String rel : new String[] {
                    "NVIDIA Corporation\\NVSMI\\nvidia-smi.exe",
                    "NVIDIA Corporation\\NVIDIA NvDLISR\\nvidia-smi.exe" }) {
                File cand = new File(programFiles, rel);
                if (cand.isFile()) {
                    return cand.getAbsolutePath();
                }
            }
        }
        return null;
    }

    /** One row per GPU; {@code error} key when nvidia-smi is missing or fails. */
    public static List<Map<String, Object>> gpus() {
        String smi = nvidiaSmiExe();
        if (smi == null) {
            return List.of(Map.of("error", "nvidia-smi not found"));
        }
        try {
            ProcessBuilder pb = new ProcessBuilder(smi,
                    "--query-gpu=index,name,utilization.gpu,memory.used,"
                            + "memory.total,temperature.gpu,power.draw",
                    "--format=csv,noheader,nounits");
            Process proc = pb.start();
            String out;
            try (InputStream in = proc.getInputStream()) {
                out = new String(in.readAllBytes()).strip();
            }
            if (!proc.waitFor(5, TimeUnit.SECONDS)) {
                proc.destroyForcibly();
                return List.of(Map.of("error", "nvidia-smi timed out"));
            }
            List<Map<String, Object>> rows = new ArrayList<>();
            for (String line : out.split("\n")) {
                if (line.isBlank()) {
                    continue;
                }
                String[] p = line.split(",");
                if (p.length != 7) {
                    continue;
                }
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("index", Integer.parseInt(p[0].strip()));
                row.put("name", p[1].strip());
                row.put("util_pct", Double.parseDouble(p[2].strip()));
                row.put("mem_used_mib", Double.parseDouble(p[3].strip()));
                row.put("mem_total_mib", Double.parseDouble(p[4].strip()));
                row.put("temp_c", Double.parseDouble(p[5].strip()));
                row.put("power_w", Double.parseDouble(p[6].strip()));
                rows.add(row);
            }
            return rows;
        } catch (Exception e) {
            return List.of(Map.of("error", String.valueOf(e.getMessage())));
        }
    }
}