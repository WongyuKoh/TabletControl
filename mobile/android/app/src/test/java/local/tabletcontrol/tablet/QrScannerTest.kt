package local.tabletcontrol.tablet

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QrScannerTest {
    @Test fun readsRotatedQrWithPaddedRows() {
        val text = "http://192.168.0.2:4176/#key=" + "a".repeat(43)
        val qr = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 340, 340)
        val stride = 672
        val bytes = ByteArray(stride * 480) { -1 }
        assertNull(QrScanner.decode(bytes, stride, 640, 480))
        for (y in 0 until qr.height) for (x in 0 until qr.width) {
            if (qr[x, y]) bytes[(x + 70) * stride + 489 - y] = 0
        }
        assertEquals(text, QrScanner.decode(bytes, stride, 640, 480))
    }
}
