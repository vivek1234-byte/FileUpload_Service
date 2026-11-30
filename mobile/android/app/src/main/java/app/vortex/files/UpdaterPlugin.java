package app.vortex.files;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * In-app updates for VORTEX, without the browser:
 *   download()  fetches vortex.apk from this repository's GitHub release, then "scans" it:
 *               the SHA-256 must match GitHub's published checksum, and the file must be VORTEX,
 *               a newer version, signed with the same key as the installed app. Otherwise it is deleted.
 *   install()   hands the verified file to Android's PackageInstaller. Android asks the user to confirm
 *               the first time; once VORTEX has installed itself, Android 12+ may update it without asking.
 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    private static final String RELEASES = "https://github.com/vivek1234-byte/FileUpload_Service/releases/download/";
    private static final String ACTION_STATUS = "app.vortex.files.UPDATE_STATUS";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private BroadcastReceiver statusReceiver;

    @Override
    public void load() {
        // Android reports the result of an install session here.
        statusReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent.class);
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        getContext().startActivity(confirm);
                    }
                    emitStatus("waiting", null);
                } else if (status == PackageInstaller.STATUS_SUCCESS) {
                    emitStatus("installed", null);
                } else {
                    emitStatus("failed", intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                }
            }
        };
        ContextCompat.registerReceiver(getContext(), statusReceiver, new IntentFilter(ACTION_STATUS), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        if (statusReceiver != null) {
            try {
                getContext().unregisterReceiver(statusReceiver);
            } catch (IllegalArgumentException ignored) {
                // already gone
            }
        }
    }

    private void emitStatus(String state, String message) {
        JSObject data = new JSObject();
        data.put("state", state);
        if (message != null) data.put("message", message);
        notifyListeners("installStatus", data);
    }

    /** Whether the user has allowed VORTEX to install updates (Android asks once per app). */
    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject result = new JSObject();
        result.put("allowed", getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(result);
    }

    /** Opens the "Install unknown apps" switch for VORTEX. */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    /** Downloads and verifies an update. Resolves { path, sha256 }; rejects with a readable reason. */
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        String expected = call.getString("sha256");
        if (url == null || !url.startsWith(RELEASES) || !url.endsWith("/vortex.apk")) {
            call.reject("Updates are only accepted from VORTEX's own GitHub releases");
            return;
        }
        worker.execute(() -> {
            File dir = new File(getContext().getCacheDir(), "updates");
            File apk = new File(dir, "vortex-update.apk");
            File part = new File(dir, "vortex-update.apk.part");
            try {
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("No space for the update");
                // Already downloaded and verified earlier? Reuse it.
                if (expected != null && apk.isFile() && expected.equalsIgnoreCase(sha256(apk))) {
                    verify(apk);
                    call.resolve(result(apk, expected));
                    return;
                }
                apk.delete();
                String actual = fetch(url, part);
                if (expected != null && !expected.equalsIgnoreCase(actual)) {
                    throw new IOException("The download was damaged (checksum mismatch). Try again.");
                }
                verify(part);
                if (!part.renameTo(apk)) throw new IOException("Could not save the update");
                call.resolve(result(apk, actual));
            } catch (Exception e) {
                part.delete();
                apk.delete();
                call.reject(e.getMessage() != null ? e.getMessage() : "Download failed");
            }
        });
    }

    private JSObject result(File apk, String sha) {
        JSObject r = new JSObject();
        r.put("path", apk.getAbsolutePath());
        r.put("sha256", sha);
        return r;
    }

    /** Streams the file to disk (GitHub redirects to its file host, which HttpURLConnection follows), hashing as it goes. */
    private String fetch(String address, File out) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(address).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(30000);
        try {
            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) throw new IOException("Download failed (HTTP " + code + ")");
            long total = conn.getContentLengthLong();
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long done = 0;
            long lastReport = 0;
            try (InputStream in = conn.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    os.write(buffer, 0, n);
                    digest.update(buffer, 0, n);
                    done += n;
                    long now = System.currentTimeMillis();
                    if (now - lastReport > 150) {
                        lastReport = now;
                        JSObject p = new JSObject();
                        p.put("bytes", done);
                        p.put("total", total);
                        notifyListeners("downloadProgress", p);
                    }
                }
            }
            return hex(digest.digest());
        } finally {
            conn.disconnect();
        }
    }

    /** The "scan": must be VORTEX, newer than what is installed, and signed with the same key. */
    private void verify(File apk) throws Exception {
        PackageManager pm = getContext().getPackageManager();
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo update = pm.getPackageArchiveInfo(apk.getPath(), flags);
        if (update == null) throw new IOException("The download is not a valid Android app");
        String me = getContext().getPackageName();
        if (!me.equals(update.packageName)) throw new IOException("The download is not a VORTEX update");
        PackageInfo installed = pm.getPackageInfo(me, flags);
        if (PackageInfoCompat.getLongVersionCode(update) <= PackageInfoCompat.getLongVersionCode(installed)) {
            throw new IOException("The download is not newer than this version");
        }
        Set<String> a = signers(update);
        if (a.isEmpty() || !a.equals(signers(installed))) {
            throw new IOException("Refused: the update is not signed with VORTEX's key");
        }
    }

    @SuppressWarnings("deprecation")
    private Set<String> signers(PackageInfo info) throws Exception {
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            sigs = info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
        } else {
            sigs = info.signatures;
        }
        Set<String> out = new HashSet<>();
        if (sigs != null) {
            for (Signature s : sigs) out.add(hex(MessageDigest.getInstance("SHA-256").digest(s.toByteArray())));
        }
        return out;
    }

    private static String sha256(File f) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buffer = new byte[64 * 1024];
            int n;
            while ((n = in.read(buffer)) != -1) digest.update(buffer, 0, n);
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    /** Installs a downloaded, verified update through Android's PackageInstaller. */
    @PluginMethod
    public void install(PluginCall call) {
        String path = call.getString("path");
        worker.execute(() -> {
            try {
                File apk = new File(path == null ? "" : path);
                String updates = new File(getContext().getCacheDir(), "updates").getCanonicalPath() + File.separator;
                if (!apk.getCanonicalPath().startsWith(updates) || !apk.isFile()) throw new IOException("The update file is missing. Download it again.");
                verify(apk); // check again right before installing

                PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(getContext().getPackageName());
                params.setSize(apk.length());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    // Android 12+: no confirmation needed once VORTEX is the app that installed itself.
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                }
                int id = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(id)) {
                    try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("vortex.apk", 0, apk.length())) {
                        byte[] buffer = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                        session.fsync(out);
                    }
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
                    Intent status = new Intent(ACTION_STATUS).setPackage(getContext().getPackageName());
                    PendingIntent pending = PendingIntent.getBroadcast(getContext(), id, status, flags);
                    session.commit(pending.getIntentSender());
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Install failed");
            }
        });
    }
}
