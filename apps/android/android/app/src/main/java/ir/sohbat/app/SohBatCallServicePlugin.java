package ir.sohbat.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.List;

/**
 * Bridge used by the web app when a voice call starts/ends:
 *   Capacitor.Plugins.SohBatCallService.startCallService()
 *   Capacitor.Plugins.SohBatCallService.stopCallService()
 *   Capacitor.Plugins.SohBatCallService.getRecentLogs()
 */
@CapacitorPlugin(
        name = "SohBatCallService",
        permissions = {
            @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
            @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
        })
public class SohBatCallServicePlugin extends Plugin {

    @PluginMethod
    public void startCallService(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        requestNotificationsThenStart(call);
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            SohBatLog.error(getContext(), "call-plugin", "Microphone permission denied for call service", null);
            call.reject("Microphone permission is required for the call service");
            return;
        }
        requestNotificationsThenStart(call);
    }

    private void requestNotificationsThenStart(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        // Denied notifications must not block the call; Android still tracks
        // the foreground service in the task manager.
        startService(call);
    }

    private void startService(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent = new Intent(context, CallForegroundService.class);
            ContextCompat.startForegroundService(context, intent);
            JSObject result = new JSObject();
            result.put("running", true);
            call.resolve(result);
        } catch (Exception e) {
            SohBatLog.error(getContext(), "call-plugin", "startCallService failed", e);
            call.reject("Could not start the call service", e);
        }
    }

    @PluginMethod
    public void stopCallService(PluginCall call) {
        try {
            getContext().stopService(new Intent(getContext(), CallForegroundService.class));
            JSObject result = new JSObject();
            result.put("running", false);
            call.resolve(result);
        } catch (Exception e) {
            SohBatLog.error(getContext(), "call-plugin", "stopCallService failed", e);
            call.reject("Could not stop the call service", e);
        }
    }

    @PluginMethod
    public void isCallServiceRunning(PluginCall call) {
        JSObject result = new JSObject();
        result.put("running", CallForegroundService.isRunning());
        call.resolve(result);
    }

    @PluginMethod
    public void getRecentLogs(PluginCall call) {
        resolveLogs(call);
    }

    /** Same payload as getRecentLogs; the web layer can share/save it. */
    @PluginMethod
    public void exportLogs(PluginCall call) {
        resolveLogs(call);
    }

    private void resolveLogs(PluginCall call) {
        try {
            List<String> lines = SohBatLog.recent(getContext(), 200);
            JSArray logs = new JSArray();
            for (String line : lines) logs.put(line);
            JSObject result = new JSObject();
            result.put("logs", logs);
            result.put("count", lines.size());
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Could not read logs", e);
        }
    }
}
