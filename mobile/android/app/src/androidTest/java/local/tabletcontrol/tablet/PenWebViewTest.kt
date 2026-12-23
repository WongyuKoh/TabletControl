package local.tabletcontrol.tablet

import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertTrue
import org.junit.Test

class PenWebViewTest {
    @Test
    fun barrelButtonReachesThePageAsAnEraser() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val ready = CountDownLatch(1)
            lateinit var view: PenWebView
            scenario.onActivity { activity ->
                view = PenWebView(activity)
                activity.setContentView(view)
                view.settings.javaScriptEnabled = true
                view.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(v: WebView, url: String) {
                        v.postVisualStateCallback(1, object : WebView.VisualStateCallback() {
                            override fun onComplete(requestId: Long) = ready.countDown()
                        })
                    }
                }
                view.loadDataWithBaseURL(null, """
                    <meta name="viewport" content="width=device-width">
                    <body style="touch-action: none; height: 100vh">
                    <script>
                    window.events = []
                    addEventListener('tabletcontrol:pen-button', e => events.push(['hover',e.detail]))
                    for (const name of ['pointerdown','pointermove','pointerup','pointercancel'])
                      addEventListener(name, e => events.push([e.type,e.pointerType,e.button,e.buttons]))
                    </script>
                """.trimIndent(), "text/html", "UTF-8", null)
            }
            assertTrue(ready.await(8, TimeUnit.SECONDS))
            var down = SystemClock.uptimeMillis()
            val property = MotionEvent.PointerProperties().apply {
                id = 0
                toolType = MotionEvent.TOOL_TYPE_STYLUS
            }
            fun send(action: Int, button: Int, x: Float, time: Long = SystemClock.uptimeMillis()) {
                instrumentation.runOnMainSync {
                    val hover = action == MotionEvent.ACTION_HOVER_ENTER ||
                        action == MotionEvent.ACTION_HOVER_MOVE || action == MotionEvent.ACTION_HOVER_EXIT
                    val coords = MotionEvent.PointerCoords().apply {
                        this.x = x
                        y = 120f
                        pressure = if (hover || action == MotionEvent.ACTION_UP) 0f else 0.6f
                    }
                    if (action == MotionEvent.ACTION_DOWN) down = time
                    val event = MotionEvent.obtain(
                        down, time, action, 1, arrayOf(property), arrayOf(coords),
                        0, button, 1f, 1f, 0, 0, InputDevice.SOURCE_STYLUS, 0,
                    )
                    try {
                        if (hover) view.dispatchGenericMotionEvent(event)
                        else assertTrue("WebView rejected event", view.dispatchTouchEvent(event))
                    } finally {
                        event.recycle()
                    }
                }
            }
            fun awaitEvent(expected: String) {
                val timeout = SystemClock.uptimeMillis() + 3000
                var result = ""
                do {
                    val latch = CountDownLatch(1)
                    instrumentation.runOnMainSync {
                        view.evaluateJavascript("events.splice(0)") {
                            result = it
                            latch.countDown()
                        }
                    }
                    assertTrue(latch.await(3, TimeUnit.SECONDS))
                    if (result.contains(expected)) return
                    SystemClock.sleep(25)
                } while (SystemClock.uptimeMillis() < timeout)
                throw AssertionError("Missing $expected in $result")
            }
            send(MotionEvent.ACTION_HOVER_ENTER, 0, 50f)
            send(MotionEvent.ACTION_HOVER_MOVE, MotionEvent.BUTTON_STYLUS_PRIMARY, 50f)
            awaitEvent("""["hover",true]""")
            send(MotionEvent.ACTION_HOVER_MOVE, 0, 50f)
            awaitEvent("""["hover",false]""")
            send(MotionEvent.ACTION_HOVER_MOVE, MotionEvent.BUTTON_STYLUS_PRIMARY, 50f)
            awaitEvent("""["hover",true]""")
            val contactTime = SystemClock.uptimeMillis()
            send(MotionEvent.ACTION_HOVER_EXIT, MotionEvent.BUTTON_STYLUS_PRIMARY, 50f, contactTime)
            send(MotionEvent.ACTION_DOWN, 0, 50f, contactTime)
            awaitEvent("""["pointerdown","pen",5,32]""")
            send(MotionEvent.ACTION_MOVE, MotionEvent.BUTTON_STYLUS_PRIMARY, 155f)
            awaitEvent("""["pointermove","pen",-1,32]""")
            send(MotionEvent.ACTION_MOVE, 0, 245f)
            awaitEvent("""["pointermove","pen",-1,32]""")
            send(MotionEvent.ACTION_UP, 0, 245f)
            awaitEvent("""["pointerup","pen",5,0]""")
            send(MotionEvent.ACTION_DOWN, 0, 70f)
            awaitEvent("""["pointerdown","pen",0,1]""")
            send(MotionEvent.ACTION_MOVE, MotionEvent.BUTTON_STYLUS_PRIMARY, 165f)
            awaitEvent("""["pointermove","pen",-1,32]""")
            send(MotionEvent.ACTION_UP, 0, 165f)
            awaitEvent("""["pointerup","pen",5,0]""")
            send(MotionEvent.ACTION_DOWN, MotionEvent.BUTTON_STYLUS_PRIMARY, 70f)
            awaitEvent("""["pointerdown","pen",5,32]""")
            send(MotionEvent.ACTION_UP, MotionEvent.BUTTON_STYLUS_PRIMARY, 70f)
            awaitEvent("""["pointerup","pen",5,0]""")
        }
    }
}
