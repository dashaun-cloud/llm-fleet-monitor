package cloud.dashaun.llmfleet;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/** CPU percent and per-drive MB/s, sampled between consecutive polls. */
public class HostStats {

    private final List<String> devices;
    private long[] prevCpu;
    private Map<String, long[]> prevDisk;

    public HostStats(List<String> devices) {
        this.devices = new ArrayList<>();
        for (String d : devices == null ? List.<String>of() : devices) {
            this.devices.add(d);
        }
    }

    public Map<String, Object> sample() {
        Double cpu = null;
        try {
            long[] t = readCpu();
            if (prevCpu != null) {
                long dt = t[0] - prevCpu[0];
                long di = t[1] - prevCpu[1];
                if (dt > 0) {
                    cpu = Math.round(1000.0 * (1.0 - (double) di / dt)) / 10.0;
                }
            }
            prevCpu = t;
        } catch (IOException e) {
            // non-Linux host: no /proc/stat
        }
        List<Map<String, Object>> drives = new ArrayList<>();
        for (String d : devices) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("name", d);
            row.put("r", null);
            row.put("w", null);
            drives.add(row);
        }
        try {
            Map<String, long[]> disks = readDiskBytes();
            if (prevDisk != null) {
                for (int i = 0; i < devices.size(); i++) {
                    String d = devices.get(i);
                    long[] cur = disks.getOrDefault(d, new long[] { 0, 0 });
                    long[] prev = prevDisk.getOrDefault(d, new long[] { 0, 0 });
                    drives.get(i).put("r", Math.round(Math.max(cur[0] - prev[0], 0) / 1e6 * 100.0) / 100.0);
                    drives.get(i).put("w", Math.round(Math.max(cur[1] - prev[1], 0) / 1e6 * 100.0) / 100.0);
                }
            }
            prevDisk = disks;
        } catch (IOException e) {
            // non-Linux host: no /proc/diskstats
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("cpu", cpu);
        out.put("drives", drives);
        return out;
    }

    /** (total_jiffies, idle_jiffies) from the first /proc/stat line. */
    static long[] readCpu() throws IOException {
        String line = Files.readAllLines(Path.of("/proc/stat")).get(0);
        String[] parts = line.strip().split("\\s+");
        long total = 0;
        long idle = 0;
        List<Long> vals = new ArrayList<>();
        for (int i = 1; i < parts.length; i++) {
            vals.add(Long.parseLong(parts[i]));
        }
        for (long v : vals) {
            total += v;
        }
        idle = vals.get(3) + (vals.size() > 4 ? vals.get(4) : 0);
        return new long[] { total, idle };
    }

    /** {device: (bytes_read, bytes_written)} from /proc/diskstats. */
    Map<String, long[]> readDiskBytes() throws IOException {
        Map<String, long[]> out = new LinkedHashMap<>();
        for (String line : Files.readAllLines(Path.of("/proc/diskstats"))) {
            String[] p = line.strip().split("\\s+");
            if (p.length > 9 && devices.contains(p[2])) {
                out.put(p[2], new long[] { Long.parseLong(p[5]) * 512, Long.parseLong(p[9]) * 512 });
            }
        }
        return out;
    }

    /** Whole-disk device names from /sys/block; empty on non-Linux hosts. */
    public static List<String> detectDisks() {
        Path base = Path.of("/sys/block");
        List<String> out = new ArrayList<>();
        try (Stream<Path> walk = Files.list(base)) {
            List<String> names = walk.map(p -> p.getFileName().toString()).sorted().toList();
            for (String n : names) {
                if (n.startsWith("loop") || n.startsWith("zram") || n.startsWith("ram")
                        || n.startsWith("sr") || n.startsWith("dm-")) {
                    continue;
                }
                if (Files.exists(base.resolve(n).resolve("partition"))) {
                    continue;
                }
                out.add(n);
            }
        } catch (IOException e) {
            // non-Linux host
        }
        return out;
    }
}