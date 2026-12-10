package ir.sohbat.app;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;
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

    /**
     * Switches the launcher icon between the light (default) and dark
     * activity-alias. The target alias is enabled first so the app never
     * momentarily has no launcher entry. Some launchers refresh the icon
     * only after a short delay or a launcher restart.
     */
    @PluginMethod
    public void setAppIcon(PluginCall call) {
        String variant = call.getString("variant", "light");
        boolean dark = "dark".equals(variant);
        try {
            Context context = getContext();
            PackageManager pm = context.getPackageManager();
            String pkg = context.getPackageName();
            ComponentName light = new ComponentName(pkg, pkg + ".MainActivityLight");
            ComponentName darkAlias = new ComponentName(pkg, pkg + ".MainActivityDark");
            ComponentName enable = dark ? darkAlias : light;
            ComponentName disable = dark ? light : darkAlias;
            pm.setComponentEnabledSetting(
                    enable,
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                    PackageManager.DONT_KILL_APP);
            pm.setComponentEnabledSetting(
                    disable,
                    PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                    PackageManager.DONT_KILL_APP);
            JSObject result = new JSObject();
            result.put("variant", dark ? "dark" : "light");
            call.resolve(result);
        } catch (Exception e) {
            SohBatLog.error(getContext(), "call-plugin", "setAppIcon failed", e);
            call.reject("Could not change the app icon", e);
        }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", context.getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            SohBatLog.error(getContext(), "call-plugin", "openAppSettings failed", e);
            call.reject("Could not open app settings", e);
        }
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
