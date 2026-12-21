package local.tabletcontrol.tablet

import android.content.Context
import android.view.MotionEvent
import android.webkit.WebView

private const val ERASER_BUTTONS = MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_SECONDARY

internal class PenWebView(context: Context) : WebView(context) {
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        val eraser = event.eraserCopy() ?: return super.dispatchTouchEvent(event)
        return try {
            super.dispatchTouchEvent(eraser)
        } finally {
            eraser.recycle()
        }
    }
}

// WebView can start text selection on barrel-button down and drop the button on moves.
// Map each contact independently to the eraser tip that WebView reports as buttons=32.
private fun MotionEvent.eraserCopy(): MotionEvent? {
    if (buttonState and ERASER_BUTTONS == 0) return null
    when (actionMasked) {
        MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP,
        MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_POINTER_UP -> Unit
        else -> return null
    }
    if ((0 until pointerCount).none { getToolType(it) == MotionEvent.TOOL_TYPE_STYLUS }) return null

    val properties = Array(pointerCount) { index ->
        MotionEvent.PointerProperties().apply {
            getPointerProperties(index, this)
            if (toolType == MotionEvent.TOOL_TYPE_STYLUS) toolType = MotionEvent.TOOL_TYPE_ERASER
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
