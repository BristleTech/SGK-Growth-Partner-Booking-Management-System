package com.shrigurukeshavprojects.growthpartner;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.robolectric.Shadows.shadowOf;

import android.app.Application;
import android.content.ComponentName;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import com.google.androidbrowserhelper.trusted.LauncherActivity;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** Starts the app's real launcher screen with the real manifest and checks which page it asks the browser to open. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = {24, 35})
public class LaunchTest {
    private static final String SITE = "https://growthpartner.shrigurukeshavprojects.com";

    private Uri opened(Intent launch) {
        Application app = RuntimeEnvironment.getApplication();
        // A browser that can show SGK pages in a custom tab
        ComponentName browser = new ComponentName("test.browser", "test.browser.Main");
        shadowOf(app.getPackageManager()).addActivityIfNotPresent(browser);
        IntentFilter web = new IntentFilter(Intent.ACTION_VIEW);
        web.addCategory(Intent.CATEGORY_BROWSABLE);
        web.addCategory(Intent.CATEGORY_DEFAULT);
        web.addDataScheme("https");
        web.addDataScheme("http");
        try {
            shadowOf(app.getPackageManager()).addIntentFilterForActivity(browser, web);
        } catch (Exception e) {
            throw new AssertionError(e);
        }
        Robolectric.buildActivity(LauncherActivity.class, launch).setup();
        shadowOf(android.os.Looper.getMainLooper()).idle();
        Intent next = shadowOf(app).getNextStartedActivity();
        assertNotNull("the app opened nothing", next);
        return next.getData();
    }

    @Test public void iconOpensTheStartPage() {
        // NEW_TASK, as the phone's home screen does (without it the library first restarts itself in a new task)
        assertEquals(SITE + "/start", opened(new Intent(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)).toString());
    }

    @Test public void sgkLinkOpensThatPage() {
        assertEquals(SITE + "/investor/login", opened(new Intent(Intent.ACTION_VIEW, Uri.parse(SITE + "/investor/login"))).toString());
    }

    @Test public void iconIsInTheAppList() {
        Application app = RuntimeEnvironment.getApplication();
        Intent i = app.getPackageManager().getLaunchIntentForPackage(app.getPackageName());
        assertNotNull(i);
        assertEquals(LauncherActivity.class.getName(), i.getComponent().getClassName());
    }
}
