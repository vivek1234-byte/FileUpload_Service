package app.vortex.files;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;

/**
 * Hands a downloaded VORTEX update (.apk) to Android's installer.
 *
 * Android always asks the user to confirm ("Do you want to update this app?"), and it only accepts
 * the update if it is signed with the same key as the installed app, so a tampered file is refused.
 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    /** Whether the user has allowed VORTEX to install updates (Android 8+ asks once per app). */
    @PluginMethod
    public void canInstall(PluginCall call) {
        boolean allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
            || getContext().getPackageManager().canRequestPackageInstalls();
        JSObject result = new JSObject();
        result.put("allowed", allowed);
        call.resolve(result);
    }

    /** Opens the "Install unknown apps" switch for VORTEX in Android's settings. */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getActivity().startActivity(intent);
        call.resolve();
    }

    /** Starts Android's installer for an .apk that was downloaded into the app's cache folder. */
    @PluginMethod
    public void install(PluginCall call) {
        String path = call.getString("path");
        if (path == null) {
            call.reject("No file given");
            return;
        }
        try {
            File apk = new File(path.replaceFirst("^file://", ""));
            // Only files the app itself downloaded into its cache are allowed.
            String cache = getContext().getCacheDir().getCanonicalPath() + File.separator;
            if (!apk.getCanonicalPath().startsWith(cache) || !apk.isFile()) {
                call.reject("The update file is missing");
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (IOException | IllegalArgumentException e) {
            call.reject("Could not open the installer: " + e.getMessage());
        }
    }
}
