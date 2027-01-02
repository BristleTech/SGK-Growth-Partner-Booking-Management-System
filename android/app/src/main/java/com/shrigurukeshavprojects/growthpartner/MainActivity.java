package com.shrigurukeshavprojects.growthpartner;

import android.widget.ImageView;
import com.google.androidbrowserhelper.trusted.LauncherActivity;

/** Opens the SGK site, showing the SGK splash screen until the first page is ready. */
public class MainActivity extends LauncherActivity {
    /** The whole splash picture fits on every phone and tablet; its edges are the same flat green as the background. */
    @Override
    protected ImageView.ScaleType getSplashImageScaleType() {
        return ImageView.ScaleType.FIT_CENTER;
    }
}
