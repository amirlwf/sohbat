package ir.sohbat.app;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONObject;

/**
 * Bounded, app-private structured error log (JSON Lines).
 * Never pass tokens, passwords, or message contents here; messages and stacks
 * are additionally sanitized before they touch disk.
 */
public final class SohBatLog {

    private static final long MAX_BYTES = 256 * 1024;
    private static final int MAX_STACK_CHARS = 4000;
    private static boolean handlerInstalled = false;

    private SohBatLog() {}

    public static synchronized void installUncaughtHandler(Context context) {
        if (handlerInstalled) return;
        handlerInstalled = true;
        final Context app = context.getApplicationContext();
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            try {
                log(app, "uncaught", "Uncaught exception on thread " + thread.getName(), error);
            } catch (Exception ignored) {
                // Logging must never mask the original crash.
            }
            if (previous != null) previous.uncaughtException(thread, error);
        });
    }

    public static void error(Context context, String source, String message, Throwable error) {
        log(context, source, message, error);
    }

    private static synchronized void log(Context context, String source, String message, Throwable error) {
        try {
            File dir = new File(context.getFilesDir(), "logs");
            if (!dir.exists() && !dir.mkdirs()) return;
            File file = new File(dir, "sohbat-errors.jsonl");
            if (file.exists() && file.length() > MAX_BYTES) {
                File rotated = new File(dir, "sohbat-errors.1.jsonl");
                if (rotated.exists()) rotated.delete();
                file.renameTo(rotated);
            }

            SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("UTC"));

            JSONObject entry = new JSONObject();
            entry.put("ts", format.format(new Date()));
            entry.put("level", "error");
            entry.put("source", sanitize(source));
            entry.put("message", sanitize(message));
            entry.put("appVersion", appVersion(context));
            entry.put("android", Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");
            entry.put("device", sanitize(Build.MANUFACTURER + " " + Build.MODEL));
            if (error != null) {
                entry.put("exception", error.getClass().getName());
                StringWriter writer = new StringWriter();
                error.printStackTrace(new PrintWriter(writer));
                String stack = sanitize(writer.toString());
                if (stack.length() > MAX_STACK_CHARS) stack = stack.substring(0, MAX_STACK_CHARS);
                entry.put("stack", stack);
            }

            try (FileOutputStream out = new FileOutputStream(file, true)) {
                out.write((entry.toString() + "\n").getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
            // Best effort only.
        }
    }

    /** Returns the most recent log lines, oldest first, capped for bridge transfer. */
    public static synchronized List<String> recent(Context context, int maxLines) {
        List<String> lines = new ArrayList<>();
        try {
            File dir = new File(context.getFilesDir(), "logs");
            for (String name : new String[] { "sohbat-errors.1.jsonl", "sohbat-errors.jsonl" }) {
                File file = new File(dir, name);
                if (!file.exists()) continue;
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (!line.trim().isEmpty()) lines.add(line);
                    }
                }
            }
        } catch (Exception ignored) {
            // Return whatever was read.
        }
        if (lines.size() > maxLines) {
            return new ArrayList<>(lines.subList(lines.size() - maxLines, lines.size()));
        }
        return lines;
    }

    private static String appVersion(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return info.versionName + " (" + info.getLongVersionCode() + ")";
        } catch (Exception e) {
            return "unknown";
        }
    }

    static String sanitize(String value) {
        if (value == null) return "";
        String result = value;
        result = result.replaceAll("(?i)Bearer\\s+[A-Za-z0-9._~+/=-]+", "Bearer [redacted]");
        result = result.replaceAll("(?i)(token|password|passwd|secret|api[_-]?key|authorization)\\s*[:=]\\s*[^\\s,;\"']+", "$1=[redacted]");
        result = result.replaceAll("(?i)([?&](token|password|secret|key)=)[^&\\s\"']+", "$1[redacted]");
        result = result.replaceAll("\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{5,}\\b", "[redacted-jwt]");
        return result;
    }
}
