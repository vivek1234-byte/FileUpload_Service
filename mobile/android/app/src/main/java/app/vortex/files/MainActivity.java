package app.vortex.files;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(UpdaterPlugin.class);  // in-app updates (see UpdaterPlugin.java)
        super.onCreate(savedInstanceState);
    }
}
