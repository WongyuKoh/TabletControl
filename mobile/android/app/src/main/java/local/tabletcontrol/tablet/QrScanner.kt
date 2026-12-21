package local.tabletcontrol.tablet

import androidx.camera.core.CameraSelector
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executors

/** Reads the Y plane directly. No photos, camera intents or remote scan service. */
internal class QrScanner(private val preview: PreviewView) {
    private var controller: LifecycleCameraController? = null
    private val worker = Executors.newSingleThreadExecutor()
    private val main = ContextCompat.getMainExecutor(preview.context)

    fun start(owner: LifecycleOwner, result: (String?) -> Unit) {
        val camera = LifecycleCameraController(preview.context)
        controller = camera
        val ready = camera.initializationFuture
        ready.addListener({
            if (controller !== camera) return@addListener
            try {
                ready.get()
                if (!camera.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) {
                    camera.cameraSelector = CameraSelector.DEFAULT_FRONT_CAMERA
                }
                camera.setEnabledUseCases(CameraController.IMAGE_ANALYSIS)
                var nextScan = 0L
                camera.setImageAnalysisAnalyzer(worker) { frame ->
                    frame.use {
                        val now = it.imageInfo.timestamp
                        if (now < nextScan) return@use
                        nextScan = now + 125_000_000L // Eight decodes per second, full-rate preview.
                        val y = it.planes.first()
                        val bytes = ByteArray(y.buffer.remaining())
                        y.buffer.get(bytes)
                        val text = decode(bytes, y.rowStride, it.width, it.height) ?: return@use
                        main.execute { if (controller === camera) result(text) }
                    }
                }
                preview.controller = camera
                camera.bindToLifecycle(owner)
            } catch (_: Exception) {
                result(null)
            }
        }, main)
    }

    fun stop() {
        controller?.let {
            controller = null
            it.clearImageAnalysisAnalyzer()
            it.unbind()
            preview.controller = null
        }
    }

    fun destroy() {
        stop()
        worker.shutdown()
    }

    companion object {
        fun decode(bytes: ByteArray, stride: Int, width: Int, height: Int): String? {
            val plane = PlanarYUVLuminanceSource(bytes, stride, height, 0, 0, width, height, false)
            return try {
                QRCodeReader().decode(BinaryBitmap(HybridBinarizer(plane))).text
            } catch (_: ReaderException) {
                null // Keep scanning until a full QR code is in view.
            }
        }
    }
}
