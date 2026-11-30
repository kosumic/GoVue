package io.github.kaminarios.govue.shell;

import android.annotation.SuppressLint;
import android.os.Build;
import android.os.Trace;
import android.view.View;
import android.view.ViewTreeObserver;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

/** One Activity creation to its first uncovered frame; labels never contain page data. */
public final class StartupTrace {
    private static final String LAUNCH = "GoVue startup: activity to content drawn";
    private static final AtomicInteger NEXT_COOKIE = new AtomicInteger();
    private final int cookie = NEXT_COOKIE.incrementAndGet();
    private final Set<String> milestones = new HashSet<>();
    private boolean finished;

    public StartupTrace() {
        if (Build.VERSION.SDK_INT >= 29) Trace.beginAsyncSection(LAUNCH, cookie);
        mark("GoVue startup: activity create");
    }

    /** Records each milestone at most once, and stops after launch completes. */
    public synchronized void mark(String name) {
        if (finished || !milestones.add(name)) return;
        Trace.beginSection(name);
        Trace.endSection();
    }

    /** Enables page diagnostics only during an active recorder's startup capture. */
    public synchronized boolean isRecording() {
        return !finished && Build.VERSION.SDK_INT >= 29 && Trace.isEnabled();
    }

    /** Page timing values are bounded and recorded once as microseconds. */
    public synchronized void timing(String name, double milliseconds) {
        if (!isRecording() || !Double.isFinite(milliseconds) || milliseconds <= 0
                || milliseconds > 120_000 || !milestones.add(name)) return;
        if (Build.VERSION.SDK_INT >= 29) Trace.setCounter(name, Math.round(milliseconds * 1000));
    }

    public void finish() {
        end("GoVue startup: content drawn");
    }

    public void cancel() {
        end("GoVue startup: destroyed before content");
    }

    private synchronized void end(String name) {
        if (finished) return;
        mark(name);
        finished = true;
        if (Build.VERSION.SDK_INT >= 29) Trace.endAsyncSection(LAUNCH, cookie);
    }

    /** Runs after a real draw, rather than merely after scheduling a frame. */
    public static void afterNextDraw(View view, Runnable callback) {
        view.getViewTreeObserver().addOnDrawListener(new ViewTreeObserver.OnDrawListener() {
            private boolean drawn;

            @Override
            public void onDraw() {
                if (drawn) return;
                drawn = true;
                // Removing listeners during onDraw is forbidden.
                view.post(() -> {
                    if (view.getViewTreeObserver().isAlive()) {
                        view.getViewTreeObserver().removeOnDrawListener(this);
                    }
                    if (view.isAttachedToWindow()) callback.run();
                });
            }
        });
    }

    public static Section section(String name) {
        return new Section(name);
    }

    /** Synchronous sections must close on their opening thread. */
    public static final class Section implements AutoCloseable {
        // Every call site uses try-with-resources; close() balances the section.
        @SuppressLint("UnclosedTrace")
        private Section(String name) {
            Trace.beginSection(name);
        }

        @Override
        public void close() {
            Trace.endSection();
        }
    }
}
