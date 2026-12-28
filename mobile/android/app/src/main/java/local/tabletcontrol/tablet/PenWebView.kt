package local.tabletcontrol.tablet

import android.content.Context
import android.graphics.Rect
import android.view.MotionEvent
import android.webkit.WebView

private const val ERASER_BUTTONS = MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_SECONDARY
private const val EXIT_TO_DOWN_MS = 32L

internal class PenWebView(context: Context) : WebView(context) {
    private class Contact(val device: Int, val pointer: Int, var erasing: Boolean)
    private class PressedExit(val device: Int, val time: Long)

    private var contact: Contact? = null
    private var hoverButtonDevice: Int? = null
    private var pressedExit: PressedExit? = null

    private fun setHoverButton(device: Int?) {
        pressedExit = null
        val wasPressed = hoverButtonDevice != null
        hoverButtonDevice = device
        val pressed = device != null
        if (pressed == wasPressed) return
        evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('tabletcontrol:pen-button',{detail:$pressed}))",
            null,
        )
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if ((0 until event.pointerCount).any { event.getToolType(it) == MotionEvent.TOOL_TYPE_STYLUS }) {
            trackButton(event)
        }
        return super.dispatchGenericMotionEvent(event)
    }

    private fun trackButton(event: MotionEvent) {
        val device = event.deviceId
        val pen = contact?.takeIf { it.device == device }
        when (event.actionMasked) {
            MotionEvent.ACTION_HOVER_ENTER, MotionEvent.ACTION_HOVER_MOVE -> {
                if (pen == null) setHoverButton(if (event.barrelPressed) device else null)
            }
            MotionEvent.ACTION_HOVER_EXIT -> {
                if (hoverButtonDevice != device) return
                setHoverButton(null)
                // An EXIT can be the last hover sample before a DOWN with no button bit.
                pressedExit = PressedExit(device, event.eventTime)
            }
            MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.ACTION_BUTTON_RELEASE -> {
                val pressed = when {
                    event.actionButton == 0 -> event.barrelPressed
                    event.actionButton and ERASER_BUTTONS != 0 -> event.actionMasked == MotionEvent.ACTION_BUTTON_PRESS
                    else -> return
                }
                if (pen == null) setHoverButton(if (pressed) device else null)
                else if (pressed) pen.erasing = true
            }
        }
    }

    private fun takeHoverButton(event: MotionEvent): Boolean {
        val exit = pressedExit
        val held = hoverButtonDevice == event.deviceId ||
            (exit != null && exit.device == event.deviceId && event.eventTime - exit.time in 0..EXIT_TO_DOWN_MS)
        setHoverButton(null)
        return held
    }

    private fun resetPen() {
        contact = null
        setHoverButton(null)
    }

    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        if (!hasWindowFocus) resetPen()
        super.onWindowFocusChanged(hasWindowFocus)
    }

    override fun onFocusChanged(focused: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
        if (!focused) resetPen()
        super.onFocusChanged(focused, direction, previouslyFocusedRect)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        val eraser = eraserEvent(event) ?: return super.dispatchTouchEvent(event)
        return try {
            super.dispatchTouchEvent(eraser)
        } finally {
            eraser.recycle()
        }
    }

    private fun eraserEvent(event: MotionEvent): MotionEvent? {
        val action = event.actionMasked
        if (action == MotionEvent.ACTION_DOWN) contact = null
        val down = action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN
        if (down && event.getToolType(event.actionIndex) == MotionEvent.TOOL_TYPE_STYLUS) {
            contact = Contact(event.deviceId, event.getPointerId(event.actionIndex), takeHoverButton(event))
        }

        val pen = contact
        if (action == MotionEvent.ACTION_CANCEL) resetPen()
        if (pen == null || pen.device != event.deviceId) return null
        val index = event.findPointerIndex(pen.pointer)
        if (index < 0 || event.getToolType(index) != MotionEvent.TOOL_TYPE_STYLUS) return null
        if (action == MotionEvent.ACTION_UP || (action == MotionEvent.ACTION_POINTER_UP && index == event.actionIndex)) {
            contact = null
        }
        if (event.barrelPressed) pen.erasing = true
        return if (pen.erasing) event.eraserCopy(index) else null
    }
}

private val MotionEvent.barrelPressed get() = buttonState and ERASER_BUTTONS != 0

// WebView can start text selection on barrel-button down and drop the button on moves.
// Keep only the active pen mapped to WebView's eraser tip (buttons=32) through UP or CANCEL.
private fun MotionEvent.eraserCopy(penIndex: Int): MotionEvent {
    val properties = Array(pointerCount) { index ->
        MotionEvent.PointerProperties().apply {
            getPointerProperties(index, this)
            if (index == penIndex) toolType = MotionEvent.TOOL_TYPE_ERASER
        }
    }
    val coords = Array(pointerCount) { MotionEvent.PointerCoords() }
    val history = historySize
    val dx = x - rawX
    val dy = y - rawY

    // Rebuild oldest first in screen coordinates, then restore the view offset.
    fun readSample(sample: Int): Long {
        coords.forEachIndexed { index, point ->
            if (sample < history) getHistoricalPointerCoords(index, sample, point)
            else getPointerCoords(index, point)
            point.x -= dx
            point.y -= dy
        }
        return if (sample < history) getHistoricalEventTime(sample) else eventTime
    }

    val firstTime = readSample(0)
    val copy = MotionEvent.obtain(
        downTime, firstTime, action, pointerCount, properties, coords,
        metaState, buttonState and ERASER_BUTTONS.inv(), xPrecision, yPrecision,
        deviceId, edgeFlags, source, flags,
    )
    for (sample in 1..history) {
        val time = readSample(sample)
        copy.addBatch(time, coords, metaState)
    }
    copy.offsetLocation(dx, dy)
    return copy
}
