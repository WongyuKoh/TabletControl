package local.tabletcontrol.tablet

import android.view.InputDevice
import android.view.MotionEvent
import android.view.MotionEvent.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36])
class PenInputTest {
    private val view = PenWebView(RuntimeEnvironment.getApplication())
    private val script get() = shadowOf(view).lastEvaluatedJavascript
    private val pen = TOOL_TYPE_STYLUS
    private val eraser = TOOL_TYPE_ERASER
    private val finger = TOOL_TYPE_FINGER
    private val side = BUTTON_STYLUS_PRIMARY
    private val secondPointer = 1 shl ACTION_POINTER_INDEX_SHIFT

    private fun assertButton(pressed: Boolean) {
        assertEquals("window.dispatchEvent(new CustomEvent('tabletcontrol:pen-button',{detail:$pressed}))", script)
    }

    private fun send(
        action: Int,
        buttons: Int = 0,
        tools: List<Int> = listOf(pen),
        time: Long = 100,
        device: Int = 7,
        changedButton: Int = 0,
    ): List<Int> {
        val properties = Array(tools.size) { index ->
            PointerProperties().apply {
                toolType = tools[index]
                id = if (toolType == finger) 4 else 9
            }
        }
        val event = MotionEvent.obtain(
            100, time, action, tools.size, properties, Array(tools.size) { PointerCoords() },
            0, buttons, 1f, 1f, device, 0,
            if (tools.first() == TOOL_TYPE_MOUSE) InputDevice.SOURCE_MOUSE else InputDevice.SOURCE_STYLUS, 0,
        )
        try {
            if (changedButton != 0) {
                // The SDK exposes getActionButton() but only the framework can set it.
                MotionEvent::class.java.getMethod("setActionButton", Int::class.java).invoke(event, changedButton)
            }
            when (event.actionMasked) {
                ACTION_HOVER_ENTER, ACTION_HOVER_MOVE, ACTION_HOVER_EXIT, ACTION_BUTTON_PRESS, ACTION_BUTTON_RELEASE -> {
                    view.dispatchGenericMotionEvent(event)
                    return emptyList()
                }
            }
            lateinit var received: List<Int>
            view.setOnTouchListener { _, touch ->
                received = (0 until touch.pointerCount).map { touch.getToolType(it) }
                assertEquals(action, touch.action)
                if (eraser in received) assertEquals(0, touch.buttonState and (side or BUTTON_SECONDARY))
                true
            }
            assertTrue(view.dispatchTouchEvent(event))
            assertEquals(tools, tools.indices.map { event.getToolType(it) })
            return received
        } finally {
            event.recycle()
        }
    }

    @Test fun hoverReportsOnlyChangesIncludingStationaryButtonEvents() {
        send(ACTION_HOVER_ENTER)
        assertNull(script)
        send(ACTION_BUTTON_PRESS, changedButton = side)
        assertButton(true)
        view.evaluateJavascript("unchanged", null)
        send(ACTION_HOVER_MOVE, side)
        send(ACTION_BUTTON_RELEASE, changedButton = BUTTON_TERTIARY)
        assertEquals("unchanged", script)
        send(ACTION_BUTTON_RELEASE, changedButton = side)
        assertButton(false)
        view.evaluateJavascript("unchanged", null)
        send(ACTION_HOVER_MOVE)
        send(ACTION_HOVER_EXIT)
        assertEquals("unchanged", script)
        assertEquals(listOf(pen), send(ACTION_DOWN))
    }

    @Test fun contactConsumesTheHeldButtonEvenWithoutAnExit() {
        send(ACTION_HOVER_MOVE, side)
        assertButton(true)
        assertEquals(listOf(eraser), send(ACTION_DOWN))
        assertButton(false)
        send(ACTION_BUTTON_RELEASE, changedButton = side)
        assertEquals(listOf(eraser), send(ACTION_MOVE))
        assertEquals(listOf(eraser), send(ACTION_UP))
        assertEquals(listOf(pen), send(ACTION_DOWN))
    }

    @Test fun pressedExitBridgesMissingDownBitForOneContact() {
        send(ACTION_HOVER_ENTER, side)
        send(ACTION_HOVER_EXIT)
        assertButton(false)
        assertEquals(listOf(eraser), send(ACTION_DOWN, time = 104))
        assertEquals(listOf(eraser), send(ACTION_MOVE, time = 105))
        assertEquals(listOf(eraser), send(ACTION_UP, time = 106))
        assertEquals(listOf(pen), send(ACTION_DOWN, time = 107))
    }

    @Test fun oldExitReleaseNewHoverAndDifferentDeviceDoNotArmANewStroke() {
        fun exit() {
            send(ACTION_HOVER_MOVE, BUTTON_SECONDARY)
            send(ACTION_HOVER_EXIT, BUTTON_SECONDARY)
        }
        exit()
        assertEquals(listOf(pen), send(ACTION_DOWN, time = 500))
        send(ACTION_UP, time = 510)
        exit()
        send(ACTION_BUTTON_RELEASE, changedButton = BUTTON_SECONDARY)
        assertEquals(listOf(pen), send(ACTION_DOWN))
        send(ACTION_UP)
        exit()
        send(ACTION_HOVER_ENTER)
        assertEquals(listOf(pen), send(ACTION_DOWN))
        send(ACTION_UP)
        exit()
        assertEquals(listOf(pen), send(ACTION_DOWN, device = 11))
    }

    @Test fun buttonPressDuringContactLatchesUntilCancelWithoutHoverScripts() {
        assertEquals(listOf(pen), send(ACTION_DOWN))
        send(ACTION_BUTTON_PRESS, changedButton = side)
        send(ACTION_BUTTON_RELEASE, changedButton = side)
        assertEquals(listOf(eraser), send(ACTION_MOVE))
        assertEquals(listOf(eraser), send(ACTION_CANCEL))
        assertEquals(listOf(pen), send(ACTION_DOWN))
        assertEquals(listOf(eraser), send(ACTION_MOVE, BUTTON_SECONDARY))
        assertEquals(listOf(eraser), send(ACTION_UP))
        assertNull(script)
    }

    @Test fun cancellationAndFocusLossClearHoverAndContact() {
        send(ACTION_HOVER_MOVE, side)
        send(ACTION_CANCEL)
        assertButton(false)
        assertEquals(listOf(pen), send(ACTION_DOWN))
        send(ACTION_UP)
        send(ACTION_HOVER_ENTER, side)
        view.onWindowFocusChanged(false)
        assertButton(false)
        view.onWindowFocusChanged(true)
        assertEquals(listOf(pen), send(ACTION_DOWN))
        assertEquals(listOf(eraser), send(ACTION_MOVE, side))
        view.onWindowFocusChanged(false)
        view.onWindowFocusChanged(true)
        assertEquals(listOf(pen), send(ACTION_MOVE))
    }

    @Test fun onlyThePenIsMappedEvenWhenItsIndexChangesAndItsIdIsReused() {
        val both = listOf(finger, pen)
        val mixed = listOf(finger, eraser)
        send(ACTION_DOWN, tools = listOf(finger))
        send(ACTION_BUTTON_PRESS, side)
        assertEquals(mixed, send(ACTION_POINTER_DOWN or secondPointer, tools = both))
        assertEquals(mixed, send(ACTION_POINTER_UP, tools = both))
        assertEquals(listOf(eraser), send(ACTION_MOVE))
        assertEquals(mixed, send(ACTION_POINTER_DOWN, tools = both))
        assertEquals(mixed, send(ACTION_POINTER_UP or secondPointer, tools = both))
        assertEquals(both, send(ACTION_POINTER_DOWN or secondPointer, tools = both))
    }

    @Test fun mouseAndFingerSecondaryButtonsPassThrough() {
        for (tool in listOf(TOOL_TYPE_MOUSE, finger)) {
            val tools = listOf(tool)
            send(ACTION_HOVER_MOVE, BUTTON_SECONDARY, tools)
            send(ACTION_BUTTON_PRESS, BUTTON_SECONDARY, tools, changedButton = BUTTON_SECONDARY)
            assertEquals(tools, send(ACTION_DOWN, BUTTON_SECONDARY, tools))
            assertEquals(tools, send(ACTION_UP, tools = tools))
        }
        assertNull(script)
        assertEquals(listOf(pen), send(ACTION_DOWN))
    }
}
