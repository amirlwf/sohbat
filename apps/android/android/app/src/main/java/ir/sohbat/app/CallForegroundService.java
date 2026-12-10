package ir.sohbat.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

/**
 * Keeps the process (and therefore the WebView WebRTC call) alive while the
 * user is in another app. The media itself stays in the WebView; this service
 * provides the microphone foreground-service declaration Android requires.
 */
public class CallForegroundService extends Service {

    static final String CHANNEL_ID = "sohbat_call";
    private static final int NOTIFICATION_ID = 1001;
    private static volatile boolean running = false;

    private PowerManager.WakeLock wakeLock;

    public static boolean isRunning() {
        return running;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        SohBatLog.installUncaughtHandler(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            createChannel();
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            acquireWakeLock();
            running = true;
        } catch (Exception e) {
            running = false;
            SohBatLog.error(this, "call-service", "Failed to start foreground call service", e);
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        releaseWakeLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "تماس صوتی صحبت", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("اعلان ثابت هنگام برقراری تماس صوتی");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Intent openApp = new Intent(this, MainActivity.class);
        openApp.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this, 0, openApp, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_pulse)
                .setContentTitle("صحبت")
                .setContentText("تماس صوتی در حال اجراست")
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pendingIntent)
                .addAction(0, "بازگشت به برنامه", pendingIntent)
                .build();
    }

    private void acquireWakeLock() {
        // Justified only for an active call: prevents the CPU sleeping and
        // stalling WebRTC timers while the screen is off. Bounded to 12h so a
        // missed stop can never hold it forever.
        try {
            PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
            if (power == null) return;
            if (wakeLock == null) {
                wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SohBat:call");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) {
                wakeLock.acquire(12L * 60L * 60L * 1000L);
            }
        } catch (Exception e) {
            SohBatLog.error(this, "call-service", "Wake lock acquire failed", e);
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception e) {
            SohBatLog.error(this, "call-service", "Wake lock release failed", e);
        }
    }
}
